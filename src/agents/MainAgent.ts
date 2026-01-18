// src/agents/MainAgent.ts

import { BrowserController } from "../controllers/BrowserController";

import { PageAnalyzer, type PageAnalysis, type PageElement } from "../tools/PageAnalyzer";

import { ToolExecutor } from "../tools/ToolExecutor";

import { tools } from "../tools/tools";

import { ContextManager } from "../security/ContextManager";

import { selectAgentProfile } from "./SubAgents";

type ZaiMessage =

    | { role: "system"; content: string }
    | { role: "user"; content: any }
    | { role: "assistant"; content?: string | null; tool_calls?: any[] }
    | { role: "tool"; tool_call_id: string; content: string };
type ActionIntent = "PAYMENT" | "SEND" | "SPAM" | "DELETE" | "NEUTRAL";

type MailProgress = {

    reviewedCount: number;

    reviewedMessageIds: string[];

    pinnedHost: string | null;

    spamMarked: number;

};

export class MainAgent {

    private conversationHistory: ZaiMessage[] = [];

    private contextManager = new ContextManager();

    private lastFailureKey: string | null = null;

    private lastFailureCount = 0;

// Успешные, но "без прогресса" действия

    private lastNoProgressKey: string | null = null;

    private lastNoProgressCount = 0;

    private awaitingUser = false;

    private pendingTask: string | null = null;

// Подтверждение пользователя на шаг "оплата/оформление"

    private commitApproval: boolean | null = null;

    private mailProgress: MailProgress = {

        reviewedCount: 0,

        reviewedMessageIds: [],

        pinnedHost: null,

        spamMarked: 0,

    };

// ===== ДЛЯ ДЕТЕКТИРОВАНИЯ ЗАЦИКЛИВАНИЯ =====
    private lastPageContent: string = "";
    private unchangedIterations: number = 0;
    private unchangedThreshold: number = 3;
    private lastExecutedTool: string = "";
    private lastToolParams: string = "";
// ==========================================

    constructor(

        private browserController: BrowserController,

        private pageAnalyzer: PageAnalyzer,

        private toolExecutor: ToolExecutor

    ) {}

    isAwaitingUser(): boolean {

        return this.awaitingUser;

    }

    private parseYesNo(raw: string): boolean | null {

        const t = String(raw ?? "")

            .trim()

            .toLowerCase();

        if (["да", "yes", "y", "ага", "ок", "окей"].includes(t)) return true;

        if (["нет", "no", "n", "неа"].includes(t)) return false;

        return null;

    }

    async continueWithUserInput(userInput: string): Promise<string> {

        if (!this.awaitingUser) return await this.executeTask(userInput);

        const yn = this.parseYesNo(userInput);

        if (yn === null) {

            this.awaitingUser = true;

            return "Нужен ответ: да или нет.";

        }

        this.awaitingUser = false;

        if (yn === false) {

            this.pendingTask = null;

            this.commitApproval = false;

            return "Ок, оплату не подтверждаю. Заказ собран, но финальный шаг (оплата/оформление) не выполнен.";

        }

        this.commitApproval = true;

        const pending = this.pendingTask;

        this.pendingTask = null;

        this.conversationHistory.push({

            role: "user",

            content: [{ type: "text", text: `User answer: ${String(userInput ?? "").trim()}` }],

        });

        this.conversationHistory = this.contextManager.compact(this.conversationHistory);

        if (pending) return await this.executeTask(pending, { continuation: true });

        return await this.executeTask(userInput);

    }

// ===== МЕТОД ПРОВЕРКИ ЗАЦИКЛИВАНИЯ =====
    private normalizeContent(content: string): string {
        return content
            .replace(/\s+/g, " ")
            .replace(/\u00a0/g, " ")
            .trim()
            .toLowerCase();
    }

    private async checkForLoop(): Promise<boolean> {
        try {
            let currentPageContent = "";

            try {
                currentPageContent = await this.browserController.getPageContent();
            } catch (e: any) {
                const errMsg = String(e?.message ?? "");

                // Frame was detached / context destroyed — навигационный глитч Playwright, не loop.
                if (
                    errMsg.includes("Frame was detached") ||
                    errMsg.includes("Execution context was destroyed") ||
                    errMsg.includes("context was destroyed")
                ) {
                    console.warn("⚠️  Navigation issue detected (Playwright error). Resetting loop detection.");
                    this.unchangedIterations = 0;
                    this.lastPageContent = "";
                    return false;
                }

                // Любая другая ошибка: не валим агента и не считаем loop.
                console.warn(`⚠️  checkForLoop: getPageContent failed: ${errMsg}`);
                this.unchangedIterations = 0;
                this.lastPageContent = "";
                return false;
            }

            const normalizedPageNow = this.normalizeContent(currentPageContent);
            const normalizedPageLast = this.normalizeContent(this.lastPageContent);

            if (normalizedPageNow === normalizedPageLast) {
                this.unchangedIterations++;

                if (this.unchangedIterations >= this.unchangedThreshold) {
                    console.warn(
                        `
⚠️  ЗАЦИКЛИВАНИЕ ОБНАРУЖЕНО: Страница не изменилась ${this.unchangedIterations} итераций подряд`
                    );
                    console.warn(
                        `   Последний инструмент: ${this.lastExecutedTool} с параметрами: ${this.lastToolParams}`
                    );
                    return true;
                }
            } else {
                this.unchangedIterations = 0;
            }

            this.lastPageContent = currentPageContent;
            return false;
        } catch (e) {
            console.error("Error in checkForLoop:", e);
            return false;
        }
    }
// ========================================

    async executeTask(userTask: string, opts?: { continuation?: boolean }): Promise<string> {

        if (!opts?.continuation) {

            this.conversationHistory = [];

            this.contextManager = new ContextManager();

            this.lastFailureKey = null;

            this.lastFailureCount = 0;

            this.lastNoProgressKey = null;

            this.lastNoProgressCount = 0;

            this.awaitingUser = false;

            this.pendingTask = null;

            this.commitApproval = null;

            this.mailProgress = {

                reviewedCount: 0,

                reviewedMessageIds: [],

                pinnedHost: null,

                spamMarked: 0,

            };

// ===== ИНИЦИАЛИЗИРУЕМ ДЕТЕКТИРОВАНИЕ ЗАЦИКЛИВАНИЯ =====
            this.lastPageContent = "";
            this.unchangedIterations = 0;
            this.lastExecutedTool = "";
            this.lastToolParams = "";
// ======================================================

            console.log(`\n🚀 AGENT: Starting task`);

            console.log(`📋 Task: ${userTask}`);

            console.log("=".repeat(70));

        }

        const maxIterations = Number(process.env.MAX_ITERATIONS ?? 20);

        const maxToolsPerIteration = Number(process.env.MAX_TOOLS_PER_ITERATION ?? 3);

        const maxTokens = Number(process.env.MAX_MODEL_TOKENS ?? 900);

        const screenshotEveryN = Math.max(1, Number(process.env.SCREENSHOT_EVERY_N ?? 2));

        const postToolWaitMs = Math.max(0, Number(process.env.POST_TOOL_WAIT_MS ?? 120));

        const profile = selectAgentProfile(userTask);

        const mailMode = profile.id === "mail";

        let finalResult = "";

        for (let iteration = 0; iteration < maxIterations; iteration++) {

            console.log(`\n📍 Iteration ${iteration + 1}/${maxIterations}`);

// ===== ПРОВЕРЯЕМ НА ЗАЦИКЛИВАНИЕ В НАЧАЛЕ ИТЕРАЦИИ =====
            const isLooped = await this.checkForLoop();
            if (isLooped) {
                console.error(
                    "\n❌ AGENT: Зацикливание! Агент повторяет одно и то же действие без результата."
                );
                console.error(`    Возможно, элемент нельзя кликнуть или он невидим.`);
                console.error(`    Последний инструмент: ${this.lastExecutedTool}`);
                console.error(`    Параметры: ${this.lastToolParams}`);
                return `Task failed after ${iteration + 1} iterations: Loop detected (tool repeated ${this.unchangedThreshold}x without page change)`;
            }
// =========================================================

            await this.dismissOverlays();

            const analysis = await this.pageAnalyzer.analyzePage();

            const currentUrl = await this.browserController.getCurrentUrl();

            const compact = this.compactAnalysis(analysis);

            const currentHost = this.safeHost(currentUrl);

            if (mailMode && !this.mailProgress.pinnedHost && currentHost) {

                this.mailProgress.pinnedHost = currentHost;

            }

            const pinnedHost = this.mailProgress.pinnedHost || currentHost;

            const allowedHosts = this.buildAllowedHosts(profile.id, pinnedHost);

            if (mailMode) {

                const msgId = this.extractMailMessageId(currentUrl);

                if (msgId && !this.mailProgress.reviewedMessageIds.includes(msgId)) {

                    this.mailProgress.reviewedMessageIds.push(msgId);

                    this.mailProgress.reviewedCount = this.mailProgress.reviewedMessageIds.length;

                    console.log(`📧 Email #${this.mailProgress.reviewedCount} opened (ID: ${msgId})`);

                }

            }

            const needScreenshot = iteration === 0 || iteration % screenshotEveryN === 0;

            const screenshotBase64 = needScreenshot ? await this.browserController.screenshot(false) : null;

            const commitRequested = this.commitApproval === true || this.taskExplicitlyRequestsCommit(userTask);

            const isPaymentStage = this.isPaymentStage(compact, currentUrl);

            const paymentActions = this.detectActionsByIntent(compact, "PAYMENT");

            if (!commitRequested && isPaymentStage && paymentActions.length > 0) {

                const example = paymentActions[0];

                finalResult = `Я остановился перед финальным шагом: «${example}».\nПодтвердить оформление/оплату? (да/нет)`;

                console.log(`💬 ${finalResult}`);

                this.conversationHistory.push({ role: "assistant", content: finalResult });

                this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                this.awaitingUser = true;

                this.pendingTask = userTask;

                return finalResult;

            }

            const blockers: string[] = [];

            if (mailMode && this.mailProgress.reviewedCount >= 10) {

                blockers.push(

                    `MAIL BLOCKER: already reviewed ${this.mailProgress.reviewedCount} emails (>=10). Do NOT open more emails. Provide final report now.`

                );

            }

            const minRemain = Number((compact as any)?.signals?.minOrderRemaining ?? 0);

            const proceedDisabled = Boolean((compact as any)?.signals?.proceedDisabled);

            if (minRemain > 0) {

                blockers.push(

                    `BLOCKER: minOrderRemaining=${minRemain}. Do NOT click proceed buttons ("Далее/Оформить/Оплатить"). You MUST add items to reach minimum order.`

                );

            }

            if (proceedDisabled && minRemain > 0) {

                blockers.push(

                    `BLOCKER: proceedDisabled=true AND minOrderRemaining>0. The proceed button is disabled because of minimum order. Fix by adding items (prefer cheapest).`

                );

            }

            if ((compact as any)?.signals?.requiredChoiceDetected) {

                blockers.push(

                    `BLOCKER: requiredChoiceDetected=true. The "Добавить" button is often disabled until you choose required options (one per group).`

                );

            }

            if (profile.id === "jobs" && this.isJobTestFlow(compact, currentUrl)) {

                blockers.push(

                    `BLOCKER: jobTestDetected=true. If applying requires a test/assessment/questionnaire, DO NOT proceed. Go back and choose another vacancy.`

                );

            }

            const userContent: any[] = [

                {

                    type: "text",

                    text:

                        `User task: ${userTask}\n` +

                        `Current URL: ${currentUrl}\n` +

                        `Active profile: ${profile.title}\n` +

                        (mailMode

                            ? `MAIL_PROGRESS: reviewedCount=${this.mailProgress.reviewedCount} spamMarked=${this.mailProgress.spamMarked} reviewedMessageIds=${JSON.stringify(

                                this.mailProgress.reviewedMessageIds.slice(0, 30)

                            )}\n`

                            : "") +

                        (mailMode ? `Pinned mail host: ${pinnedHost || ""}\n` : "") +

                        (blockers.length ? `\n${blockers.join("\n")}\n` : "\n") +

                        `\nPAGE ANALYSIS (compact; use it, don't invent selectors):\n` +

                        JSON.stringify(compact, null, 2),

                },

            ];

            if (screenshotBase64) {

                userContent.push({

                    type: "image_url",

                    image_url: { url: `data:image/jpeg;base64,${screenshotBase64}` },

                });

            }

            const messages: ZaiMessage[] = [

                { role: "system", content: this.buildSystemPrompt(profile.systemAddendum, userTask, profile.id, pinnedHost) },

                ...this.conversationHistory,

                { role: "user", content: userContent },

            ];

            let responseJson: any;

            try {

                responseJson = await this.zaiChatCompletions({

                    model: process.env.LLM_MODEL || process.env.ZAI_MODEL || "glm-4.6v-flash",

                    messages,

                    tools,

                    tool_choice: "auto",

                    max_tokens: maxTokens,

                    stream: false,

                });

            } catch (e: any) {

                const msg = e?.message ?? String(e);

                return `❌ Ошибка API: ${msg}`;

            }

            const choice = responseJson?.choices?.[0];

            if (!choice) return "❌ Ошибка: пустой ответ от модели.";

            const assistantMsg = choice?.message ?? {};

            const assistantText = typeof assistantMsg?.content === "string" ? assistantMsg.content : undefined;

            const toolCalls: any[] = Array.isArray(assistantMsg?.tool_calls) ? assistantMsg.tool_calls : [];

            if (assistantText) {

                console.log(`💬 ${assistantText}`);

                finalResult = assistantText;

                this.conversationHistory.push({

                    role: "assistant",

                    content: assistantText ?? null,

                    tool_calls: toolCalls.length ? toolCalls : undefined,

                });

                this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                const looksLikeQuestion = /[?？]\s*$/.test(assistantText.trim());

                const asksYesNo = /\((да|нет)\)/i.test(assistantText) || /да\/нет/i.test(assistantText);

                if (!toolCalls.length && !looksLikeQuestion && !asksYesNo) {

                    this.conversationHistory.push({

                        role: "system",

                        content:

                            "You MUST use tool_calls to act. Do NOT write 'Now calling ...' as plain text. Retry immediately using tool_calls.",

                    });

                    this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                    continue;

                }

                if (!toolCalls.length && (looksLikeQuestion || asksYesNo)) {

                    this.awaitingUser = true;

                    this.pendingTask = userTask;

                    return assistantText;

                }

            }

            for (let i = 0; i < Math.min(toolCalls.length, maxToolsPerIteration); i++) {

                await this.dismissOverlays();

                const toolCall = toolCalls[i];

                const toolCallId = toolCall?.id;

                const toolName: string | undefined = toolCall?.function?.name;

                if (!toolCallId || !toolName) {

                    finalResult = "❌ Некорректный tool_call от модели (нет id или name).";

                    console.log(finalResult);

                    break;

                }

                let toolArgs: any = {};

                try {

                    const rawArgs = toolCall?.function?.arguments;

                    toolArgs = typeof rawArgs === "string" ? JSON.parse(rawArgs) : rawArgs ?? {};

                } catch {

                    toolArgs = {};

                }

                if (

                    toolName === "click_text" &&

                    typeof toolArgs?.text === "string" &&

                    /перейти\s+к\s+основному\s+контенту/i.test(toolArgs.text)

                ) {

                    this.conversationHistory.push({

                        role: "system",

                        content: 'Do NOT click "Перейти к основному контенту" (skip link). It is not needed for completing tasks.',

                    });

                    this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                    continue;

                }

                if (mailMode && toolName === "navigate") {

                    const targetHost = this.safeHost(String(toolArgs?.url || ""));

                    if (targetHost && !this.isAllowedHost(targetHost, allowedHosts)) {

                        this.conversationHistory.push({

                            role: "system",

                            content:

                                `MAIL MODE: navigation to other domains is forbidden. ` +

                                `Stay on the current mail service domain (${pinnedHost || currentHost || "current host"}).`,

                        });

                        this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                        continue;

                    }

                }

                console.log(`🔧 Tool: ${toolName}`);

                console.log(` Input: ${JSON.stringify(toolArgs)}`);

// ===== СОХРАНЯЕМ ИНФОРМАЦИЮ ДЛЯ ОТЛАДКИ ЗАЦИКЛИВАНИЯ =====
                this.lastExecutedTool = toolName;
                this.lastToolParams = JSON.stringify(toolArgs);
// =========================================================
                const beforeUrl = await this.browserController.getCurrentUrl();
                const beforeMsgId = mailMode ? this.extractMailMessageId(beforeUrl) : null;

                const toolResult = await this.toolExecutor.execute(toolName, toolArgs);

                const toolResultStr = JSON.stringify(toolResult);

                const afterUrl = await this.browserController.getCurrentUrl();
                const afterMsgId = mailMode ? this.extractMailMessageId(afterUrl) : null;

                console.log(` Result: ${toolResultStr}`);

// ⚠️ КРИТИЧЕСКОЕ ДОБАВЛЕНИЕ: JOBS - ждём загрузки формы отклика
                if (profile.id === "jobs" && toolName === "click_text" && /откликнуться|respond|apply|отклик/i.test(String(toolArgs?.text || ""))) {
                    if (toolResult.success) {
                        console.log("⏳ JOBS: Ожидание загрузки формы отклика...");
                        await this.browserController.wait(1500);
                    }
                }

                if (

                    mailMode &&

                    toolName === "click_text" &&

                    typeof toolArgs?.text === "string" &&

                    /spam|спам/i.test(toolArgs.text) &&

                    toolResult.success

                ) {

                    this.mailProgress.spamMarked += 1;

                }

                const noProgress =

                    (mailMode
                        ? ((beforeMsgId && afterMsgId === beforeMsgId) || (!beforeMsgId && !afterMsgId && afterUrl === beforeUrl))
                        : afterUrl === beforeUrl) &&

                    ["click_text", "click", "press_key", "navigate"].includes(toolName);

                if (toolResult.success && noProgress) {

                    const key = `NOPROGRESS:${toolName}:${JSON.stringify(toolArgs)}:${beforeUrl}`;

                    if (key === this.lastNoProgressKey) this.lastNoProgressCount += 1;

                    else {

                        this.lastNoProgressKey = key;

                        this.lastNoProgressCount = 1;

                    }

                    this.conversationHistory.push({

                        role: "system",

                        content:

                            `NO_PROGRESS_DETECTED: tool=${toolName} args=${JSON.stringify(toolArgs)} ` +

                            `URL did not change (${beforeUrl}). You MUST change strategy; repeating same action is forbidden.`,

                    });

                    this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                    if (this.lastNoProgressCount >= 2) break;

                } else {

                    this.lastNoProgressKey = null;

                    this.lastNoProgressCount = 0;

                }

                const errCode = String((toolResult as any)?.error ?? "");

                if (!toolResult.success && (errCode === "USER_CANCELLED" || errCode === "USERCANCELLED")) {

                    finalResult = "Ок, остановился перед потенциально необратимым действием. Подтвердить выполнение? (да/нет)";

                    console.log(`💬 ${finalResult}`);

                    this.conversationHistory.push({ role: "assistant", content: finalResult });

                    this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                    this.awaitingUser = true;

                    this.pendingTask = userTask;

                    return finalResult;

                }

                if (!toolResult.success) {

                    const key = `${toolName}:${JSON.stringify(toolArgs)}`;

                    if (key === this.lastFailureKey) this.lastFailureCount += 1;

                    else {

                        this.lastFailureKey = key;

                        this.lastFailureCount = 1;

                    }

                    const err = String((toolResult as any)?.error || "");

                    const looksDisabled = /disabled|not clickable|timeout|no_effect/i.test(err);

                    if (looksDisabled) {

                        this.conversationHistory.push({

                            role: "system",

                            content:

                                "The action failed or had no effect. Do NOT repeat the same tool call. " +

                                "Use PAGE ANALYSIS: choose another element, scroll, or go back.",

                        });

                    }

                    if (this.lastFailureCount >= 2) {

                        this.conversationHistory.push({

                            role: "system",

                            content:

                                "Repeated failure detected. You are forbidden to repeat the same tool call with same args. Change strategy immediately.",

                        });

                        this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                        break;

                    }

                } else {

                    this.lastFailureKey = null;

                    this.lastFailureCount = 0;

                }

                this.conversationHistory.push({ role: "tool", tool_call_id: toolCallId, content: toolResultStr });

                this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                if (postToolWaitMs > 0) await this.browserController.wait(postToolWaitMs);

                if (mailMode) {

                    const afterHost = this.safeHost(afterUrl);

                    if (afterHost && !this.isAllowedHost(afterHost, allowedHosts)) {

                        try {

                            await this.toolExecutor.execute("close_tab", {});

                        } catch {}

                        await this.browserController.wait(200);

                        const url2 = await this.browserController.getCurrentUrl();

                        const host2 = this.safeHost(url2);

                        if (host2 && !this.isAllowedHost(host2, allowedHosts)) {

                            try {

                                await this.toolExecutor.execute("go_back", {});

                            } catch {}

                            await this.browserController.wait(200);

                        }

                        this.conversationHistory.push({

                            role: "system",

                            content: `External navigation detected (${afterHost}). Ignore and stay in mail UI.`,

                        });

                        this.conversationHistory = this.contextManager.compact(this.conversationHistory);

                    }

                }

            }

            console.log("\n" + "-".repeat(70));

        }

        console.log("\n" + "=".repeat(70));

        if (profile.id === "mail") {

            const total = this.mailProgress.reviewedCount;

            const spam = this.mailProgress.spamMarked;

            const ham = Math.max(0, total - spam);

            finalResult =

                (finalResult || "") +

                `\n[STATS] Обработано писем: ${total}; помечено как спам: ${spam}; оставлено как не спам: ${ham}.`;

        }

        console.log(`✅ Результат:\n${finalResult || "Достигнут лимит итераций."}`);

        return finalResult || "Достигнут лимит итераций. Уточните задачу или добавьте детали.";

    }

    private async dismissOverlays(): Promise<boolean> {

        try {

            const page = await this.browserController.getPage();

            const locators = [

                page.locator("button[aria-label*='close' i], button[title*='close' i]"),

                page.locator("button[aria-label*='закры' i], button[title*='закры' i]"),

                page.locator("[role='button'][aria-label*='close' i], [role='button'][title*='close' i]"),

                page.locator("[role='button'][aria-label*='закры' i], [role='button'][title*='закры' i]"),

                page.locator("[role='dialog'] button[aria-label*='close' i], [role='alertdialog'] button[aria-label*='close' i]"),

                page.locator("[role='dialog'] button[aria-label*='закры' i], [role='alertdialog'] button[aria-label*='закры' i]"),

                page.locator("[data-test*='close' i], [data-testid*='close' i], [class*='close' i]"),

            ];

            for (const loc of locators) {

                try {

                    const first = loc.first();

                    if (await first.isVisible({ timeout: 200 })) {

                        await first.click({ timeout: 800 });

                        return true;

                    }

                } catch {}

            }

            try {

                await page.keyboard.press("Escape");

            } catch {}

            return false;

        } catch {

            return false;

        }

    }

    private compactAnalysis(analysis: PageAnalysis) {

        const visibleOnly = <T extends { visible?: boolean }>(arr: T[]) =>

            (arr || []).filter((x) => x && x.visible !== false);

        const mainText = String((analysis as any).mainText ?? "");

        const mainTextLimit = Number(process.env.MAIN_TEXT_LIMIT ?? 900);

        return {

            url: analysis.url,

            title: analysis.title,

            pageStructure: analysis.pageStructure,

            alerts: (analysis as any).alerts || [],

            signals: (analysis as any).signals || {},

            inputs: visibleOnly(analysis.inputs || []).slice(0, 14),

            toggles: visibleOnly((((analysis as any).toggles || []) as any[]) ?? []).slice(0, 26),

            buttons: visibleOnly(analysis.buttons || []).slice(0, 26),

            links: visibleOnly(analysis.links || []).slice(0, 18),

            mainText: mainTextLimit > 0 ? mainText.slice(0, mainTextLimit) : mainText,

        };

    }

    private safeHost(url: string): string {

        try {

            return new URL(url).host.toLowerCase();

        } catch {

            return "";

        }

    }

    private extractMailMessageId(url: string): string | null {

        try {

            const u = new URL(url);

            const m = u.pathname.match(/\/messages\/(\d+)/);

            return m ? m[1] : null;

        } catch {

            return null;

        }

    }

    private getBaseDomain(host: string): string {

        const parts = (host || "").split(".").filter(Boolean);

        if (parts.length < 2) return host || "";

        return parts.slice(-2).join(".");

    }

    private buildAllowedHosts(profileId: string, originHost: string): Set<string> {

        const s = new Set<string>();

        if (!originHost) return s;

        s.add(originHost);

        if (profileId === "mail") s.add(this.getBaseDomain(originHost));

        return s;

    }

    private isAllowedHost(targetHost: string, allowedHosts: Set<string>): boolean {

        const th = (targetHost || "").toLowerCase();

        if (!th) return false;

        if (allowedHosts.has(th)) return true;

        const base = this.getBaseDomain(th);

        return allowedHosts.has(base);

    }

    private classifyIntent(label: string): ActionIntent {

        const s = (label ?? "").toLowerCase().trim();

        if (/(оплат|оплата|к оплате|pay\b|payment\b|checkout\b|place order|confirm)/i.test(s)) return "PAYMENT";

        if (/(отправ|send\b|submit\b|apply\b|отклик)/i.test(s)) return "SEND";

        if (/(спам|в спам|report spam|mark as spam)/i.test(s)) return "SPAM";

        if (/(удал|delete\b|remove\b|trash\b|корзин)/i.test(s)) return "DELETE";

        return "NEUTRAL";

    }

    private detectActionsByIntent(compact: any, intent: ActionIntent): string[] {

        const takeLabel = (e: PageElement) => (e?.text || (e as any)?.href || (e as any)?.placeholder || "").trim();

        const hits: string[] = [];

        for (const b of (compact?.buttons ?? []) as PageElement[]) {

            const label = takeLabel(b);

            if (!label) continue;

            if (this.classifyIntent(label) === intent) hits.push(label);

            if (hits.length >= 6) break;

        }

        if (hits.length < 6) {

            for (const l of (compact?.links ?? []) as PageElement[]) {

                const label = takeLabel(l);

                if (!label) continue;

                if (this.classifyIntent(label) === intent) hits.push(label);

                if (hits.length >= 6) break;

            }

        }

        return Array.from(new Set(hits));

    }

    private isPaymentStage(compact: any, url: string): boolean {

        const u = String(url ?? "").toLowerCase();

        if (/(payment|pay|checkout)/i.test(u)) return true;

        const text = [

            String(compact?.title ?? ""),

            String(compact?.pageStructure ?? ""),

            String(compact?.mainText ?? ""),

            ...(compact?.alerts ?? []).map((x: any) => String(x ?? "")),

        ]

            .join(" ")

            .toLowerCase();

        const hints = ["оплат", "payment", "pay", "подтверд", "confirm", "к оплате", "оформ"];

        return hints.some((h) => text.includes(h));

    }

    private isJobTestFlow(compact: any, url: string): boolean {

        const u = String(url ?? "").toLowerCase();

        const text = [

            String(compact?.title ?? ""),

            String(compact?.pageStructure ?? ""),

            String(compact?.mainText ?? ""),

            ...(compact?.alerts ?? []).map((x: any) => String(x ?? "")),

        ]

            .join(" ")

            .toLowerCase();

        const hints = ["тест", "assessment", "опрос", "анкета", "questionnaire", "quiz", "test task", "задание", "экзамен"];

        if (hints.some((h) => text.includes(h))) return true;

        if (/(assessment|test|quiz|questionnaire)/i.test(u)) return true;

        return false;

    }

    private taskExplicitlyRequestsCommit(task: string): boolean {

        const t = (task ?? "").toLowerCase();

        const commitWords = ["оплати", "оплатить", "подтверди", "подтвердить", "send", "submit", "apply", "отправь", "оформи"];

        return commitWords.some((w) => t.includes(w));

    }

    private taskAllowsCombo(task: string): boolean {

        const t = (task ?? "").toLowerCase();

        return ["комбо", "набор", "выгодно"].some((w) => t.includes(w));

    }

    private taskMentionsRestaurant(task: string): boolean {

        const t = (task ?? "").toLowerCase();

        return /(ресторан|вкусно\s*и\s*точка|kfc|burger\s*king|бургер\s*кинг|макдоналдс)/i.test(t);

    }

    private buildSystemPrompt(profileAddendum: string, userTask: string, profileId: string, originHost: string): string {

        const allowCombo = this.taskAllowsCombo(userTask);

        const restaurantMentioned = this.taskMentionsRestaurant(userTask);

        const jobsExtra =
            profileId === "jobs"
                ? `

Доп. правило для вакансий:

- ПЕРЕД откликом: откройте резюме в профиле (https://hh.ru/applicant/resumes) и изучите ключевую информацию (опыт, навыки, образование).

- ВАЖНО: После клика "Откликнуться" страница загружается асинхронно. Ждёшь 1-2 сек, затем анализируешь форму.

- На форме отклика часто есть текстовое поле "Сопроводительное письмо" или "Дополнительная информация". Заполни его (2-3 предложения о релевантности опыта).

- Используй tool "type" для ввода текста: найди selector поля, затем используй type с текстом письма.

- Если при отклике появляется тест/анкета/assessment, НЕ проходи его. Вернись назад и выбери другую вакансию.

`.trim()
                : "";

        const mailExtra =

            profileId === "mail"

                ? `

Доп. правило для почты:

- Предположи, что пользователь уже вошёл в почту в этом browser_profile. Логин/2FA не выполняй.

- НЕЛЬЗЯ уходить на другие домены. Работай только внутри текущего почтового сервиса (${originHost || "current mail host"}).

- Письма считаются просмотренными по URL /messages/ (уникальный ID). Не кликай \"Следующий\" бесконечно если URL не меняется.

- Не кликай ссылки внутри письма.

- Если всплывает попап/модалка — закрывай крестиком/Close/Закрыть или Escape.

- ВАЖНО: После каждого клика на письмо используй wait(500-800ms) для загрузки письма, потом анализируй контент.

- В конце выведи список помеченных как спам + строку [STATS].

`.trim()

                : "";

        return `

Ты — автономный AI-агент, который управляет браузером через tools.

ЖЁСТКИЕ ПРАВИЛА:

- Любые действия делай ТОЛЬКО через tool_calls. Не пиши "Now calling tool..." текстом.

- Используй click_text для кликов по видимому тексту.

- НЕ кликай \"Перейти к основному контенту\" (skip link).

- Если действие прошло успешно, но URL/страница визуально не меняются — НЕ повторяй тот же шаг, меняй стратегию.

ОСТАНОВКА:

- Останавливайся и спрашивай подтверждение ТОЛЬКО перед оплатой/подтверждением/оформлением (PAYMENT intent).

ПОИСК:

- Для поиска на странице используй search_on_page. ${restaurantMentioned ? "Пользователь указал ресторан — приоритет поиска максимальный." : ""}

ВЫБОР ПОЗИЦИЙ:

- ${

            allowCombo

                ? "Разрешено выбирать комбо/набор, т.к. пользователь это указал."

                : "ЗАПРЕЩЕНО выбирать товары с 'Комбо'/'Набор'/'Выгодно', если пользователь явно не просил."

        }

${jobsExtra}

${mailExtra}

${profileAddendum}

`.trim();

    }

    private getApiKey(): string {

        const key = process.env.ZAI_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY;

        if (!key) throw new Error("API key is not set. Set ANTHROPIC_AUTH_TOKEN (или ZAI_API_KEY) in .env.local.");

        return key;

    }

    private getBaseUrl(): string {

        const raw = process.env.ZAI_BASE_URL || process.env.ANTHROPIC_BASE_URL || "https://api.z.ai/api/paas/v4";

        const normalized = raw.replace(/\/+$/, "");

        if (normalized.endsWith("/api/anthropic")) return normalized.replace(/\/api\/anthropic$/, "/api/paas/v4");

        return normalized;

    }

    private async fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {

        const controller = new AbortController();

        const t = setTimeout(() => controller.abort(), timeoutMs);

        try {

            return await fetch(url, { ...init, signal: controller.signal });

        } finally {

            clearTimeout(t);

        }

    }

    private async zaiChatCompletions(body: any): Promise<any> {

        const apiKey = this.getApiKey();

        const baseUrl = this.getBaseUrl();

        const url = `${baseUrl}/chat/completions`;

        const timeoutMs = Number(process.env.LLM_FETCH_TIMEOUT_MS ?? 35000);

        const retries = Number(process.env.LLM_FETCH_RETRIES ?? 3);

        let lastErr: any = null;

        for (let attempt = 1; attempt <= retries; attempt++) {

            try {

                const res = await this.fetchWithTimeout(

                    url,

                    {

                        method: "POST",

                        headers: {

                            "Content-Type": "application/json",

                            Authorization: `Bearer ${apiKey}`,

                            "Accept-Language": "en-US,en",

                        },

                        body: JSON.stringify(body),

                    },

                    timeoutMs

                );

                const text = await res.text();

                let json: any = null;

                try {

                    json = text ? JSON.parse(text) : null;

                } catch {

                    json = null;

                }

                if (!res.ok) {

                    const msg =

                        json?.error?.message ||

                        json?.message ||

                        `HTTP ${res.status} ${res.statusText}: ${String(text ?? "").slice(0, 500)}`;

                    throw new Error(msg);

                }

                return json;

            } catch (e: any) {

                lastErr = e;

                const backoff = 500 * Math.pow(2, attempt - 1);

                await this.browserController.wait(backoff);

            }

        }

        throw lastErr ?? new Error("LLM fetch failed");

    }

}
