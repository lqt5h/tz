// src/tools/ToolExecutor.ts

import readline from "readline";
import { BrowserController } from "../controllers/BrowserController";
import { PageAnalyzer } from "./PageAnalyzer";
import type { ActionResult } from "../types";
import { SecurityLayer, type SecurityBridge } from "../security/SecurityContext";

export class ToolExecutor {
    private pageAnalyzer: PageAnalyzer;
    private security: SecurityLayer;

    constructor(private browser: BrowserController, rl: readline.Interface, bridge: SecurityBridge) {
        this.pageAnalyzer = new PageAnalyzer(browser);
        this.security = new SecurityLayer(rl, bridge);
    }

    private getSecurityReason(input: any): string {
        const s = JSON.stringify(input ?? {}).toLowerCase();
        const reasons: { kw: string; reason: string }[] = [
            { kw: "оплат", reason: "Похоже на оплату." },
            { kw: "pay", reason: "Looks like a payment action." },
            { kw: "checkout", reason: "Looks like proceeding to checkout." },
            { kw: "оформ", reason: "Похоже на финальное оформление заказа." },
            { kw: "подтверд", reason: "Похоже на подтверждение необратимого действия." },
            { kw: "submit", reason: "Looks like submitting a form." },
            { kw: "send", reason: "Looks like sending a message/application." },
            { kw: "отправ", reason: "Похоже на отправку формы/сообщения." },
            { kw: "отклик", reason: "Похоже на отправку отклика." },
            { kw: "delete", reason: "Looks like deleting something." },
            { kw: "удал", reason: "Похоже на удаление/перемещение." },
            { kw: "remove", reason: "Looks like removing something." },
            { kw: "spam", reason: "Looks like marking as spam." },
            { kw: "спам", reason: "Похоже на пометку как спам." },
            { kw: "корзин", reason: "Похоже на перемещение в корзину." },
            { kw: "trash", reason: "Looks like moving to trash." },
        ];
        const matched = reasons.find((r) => s.includes(r.kw));
        const base = "Возможна оплата/оформление/удаление/отправка. Требуется подтверждение.";
        return matched ? `${base} ${matched.reason}` : base;
    }

    private stripMarkdownLinks(text: string): string {
        // "[name](mailto:...)" -> "name"
        return String(text ?? "")
            .replace(/\[([^]]+)\]\(([^)]+)\)/g, "$1")
            .replace(/\s+/g, " ")
            .trim();
    }

    private normalizeForDiff(s: string): string {
        return String(s ?? "")
            .replace(/\s+/g, " ")
            .replace(/\u00a0/g, " ")
            .trim()
            .toLowerCase()
            .slice(0, 12000);
    }

    private isYahooHost(url: string): boolean {
        try {
            const u = new URL(url);
            return /(^|\.)mail\.yahoo\.com$/i.test(u.host);
        } catch {
            return false;
        }
    }

    private isYahooMailList(url: string): boolean {
        // list: https://in.mail.yahoo.com/d/folders/1
        // message: https://in.mail.yahoo.com/d/folders/1/messages/15212
        try {
            const u = new URL(url);
            if (!/(^|\.)mail\.yahoo\.com$/i.test(u.host)) return false;
            const isFolders = /\/d\/folders\/\d+/i.test(u.pathname);
            const isMessage = /\/messages\/\d+/i.test(u.pathname);
            return isFolders && !isMessage;
        } catch {
            return false;
        }
    }

    private isYahooMailMessage(url: string): boolean {
        try {
            const u = new URL(url);
            if (!/(^|\.)mail\.yahoo\.com$/i.test(u.host)) return false;
            return /\/d\/folders\/\d+\/messages\/\d+/i.test(u.pathname) || /\/messages\/\d+/i.test(u.pathname);
        } catch {
            return false;
        }
    }

    private isNextMessageIntent(text: string): boolean {
        const t = (text ?? "").toLowerCase();
        return (
            t.includes("next message") ||
            t.includes("следующ") ||
            t.includes("→") ||
            t.includes("вправо") ||
            t.includes("next conversation")
        );
    }

    private isPrevMessageIntent(text: string): boolean {
        const t = (text ?? "").toLowerCase();
        return (
            t.includes("previous message") ||
            t.includes("предыдущ") ||
            t.includes("←") ||
            t.includes("влево") ||
            t.includes("previous conversation")
        );
    }

    private pickBestMatchByText(
        items: any[],
        cleanedText: string
    ): { selector?: string; text?: string } | null {
        if (!Array.isArray(items) || !items.length) return null;

        const ct = cleanedText.toLowerCase();
        const ctShort = ct.slice(0, 24);

        const scored = items
            .map((it) => {
                const t = String(it?.text ?? "").toLowerCase();
                const sel = String(it?.selector ?? "");
                let score = 0;

                // Точное/частичное совпадение текста
                if (t === ct) score += 100;
                if (t.includes(ctShort) && ctShort.length >= 6) score += 60;
                if (t.includes(ct.slice(0, 12)) && ct.length >= 12) score += 40;

                // Похоже на “письмо/элемент списка”
                if (/message|mail|item|row|list/i.test(sel)) score += 10;

                return { it, score };
            })
            .sort((a, b) => b.score - a.score);

        if (!scored.length || scored[0].score <= 0) return null;
        return scored[0].it ?? null;
    }

    async execute(toolName: string, input: any): Promise<ActionResult<any>> {
        try {
            // Security gate
            if (this.security.isDestructive(toolName, input)) {
                const ok = await this.security.requestConfirmation(toolName, input, this.getSecurityReason(input));
                if (!ok) {
                    return {
                        success: false,
                        message: "❌ Отменено пользователем (security layer)",
                        error: "USER_CANCELLED",
                    } as any;
                }
            }

            switch (toolName) {
                case "navigate": {
                    if (!input?.url) {
                        return { success: false, message: "Navigation failed", error: "Missing input.url" } as any;
                    }
                    await this.browser.navigateTo(String(input.url));
                    return { success: true, message: `✅ Переход на ${String(input.url)}` } as any;
                }

                case "analyze_page": {
                    const analysis = await this.pageAnalyzer.analyzePage();
                    return { success: true, message: "✅ Страница проанализирована", data: analysis } as any;
                }

                case "click": {
                    if (!input?.selector) {
                        return { success: false, message: "Failed to click", error: "Missing input.selector" } as any;
                    }
                    await this.browser.click(String(input.selector));
                    await this.browser.wait(250);
                    return { success: true, message: `✅ Кликнул на ${String(input.selector)}` } as any;
                }

                case "click_text": {
                    if (!input?.text) {
                        return { success: false, message: "Failed to click text", error: "Missing input.text" } as any;
                    }

                    const beforeUrl = await this.browser.getCurrentUrl();
                    const beforeHtml = this.normalizeForDiff(await this.browser.getPageContent());

                    const cleanedText = this.stripMarkdownLinks(String(input.text));

                    await this.browser.clickText(cleanedText, Boolean(input.exact));
                    await this.browser.wait(300);

                    let afterUrl = await this.browser.getCurrentUrl();
                    let afterHtml = this.normalizeForDiff(await this.browser.getPageContent());

                    // Helper: считаем, что “ничего не произошло”, если HTML одинаковый
                    const htmlUnchanged = afterHtml === beforeHtml;

                    // 1) Yahoo inbox: если остались в списке — применяем Yahoo fallback
                    if (this.isYahooMailList(beforeUrl) && this.isYahooMailList(afterUrl)) {
                        // Fallback #1: клик по message-list-item
                        try {
                            await this.browser.click('a[data-test-id="message-list-item"]');
                            await this.browser.wait(350);
                            afterUrl = await this.browser.getCurrentUrl();
                            afterHtml = this.normalizeForDiff(await this.browser.getPageContent());
                            if (!this.isYahooMailList(afterUrl) || afterHtml !== beforeHtml) {
                                return {
                                    success: true,
                                    message:
                                        `✅ Кликнул на текст "${cleanedText}". ` +
                                        `Письмо не открылось, применил fallback: a[data-test-id="message-list-item"]. URL: ${afterUrl}`,
                                } as any;
                            }
                        } catch {
                            // ignore
                        }

                        // Fallback #2: Enter
                        try {
                            await this.browser.pressKey("Enter");
                            await this.browser.wait(350);
                            afterUrl = await this.browser.getCurrentUrl();
                            afterHtml = this.normalizeForDiff(await this.browser.getPageContent());
                            if (!this.isYahooMailList(afterUrl) || afterHtml !== beforeHtml) {
                                return {
                                    success: true,
                                    message: `✅ Кликнул на текст "${cleanedText}". Письмо не открылось, применил fallback: Enter. URL: ${afterUrl}`,
                                } as any;
                            }
                        } catch {
                            // ignore
                        }

                        return {
                            success: false,
                            message: `⚠️ click_text без эффекта (Yahoo inbox): "${cleanedText}"`,
                            error: "NO_EFFECT",
                        } as any;
                    }

                    // 2) Универсальный fallback: если HTML не изменился — пробуем кликнуть по selector из analyze_page
                    if (htmlUnchanged) {
                        try {
                            const analysis = await this.pageAnalyzer.analyzePage();

                            const candidate =
                                this.pickBestMatchByText((analysis as any)?.links ?? [], cleanedText) ??
                                this.pickBestMatchByText((analysis as any)?.buttons ?? [], cleanedText);

                            const selector = String(candidate?.selector ?? "");

                            if (selector) {
                                await this.browser.click(selector);
                                await this.browser.wait(350);
                                afterUrl = await this.browser.getCurrentUrl();
                                afterHtml = this.normalizeForDiff(await this.browser.getPageContent());

                                if (afterHtml !== beforeHtml) {
                                    return {
                                        success: true,
                                        message:
                                            `✅ Кликнул на текст "${cleanedText}". ` +
                                            `Первичный клик не изменил страницу, применил fallback selector: ${selector}. URL: ${afterUrl}`,
                                    } as any;
                                }
                            }
                        } catch {
                            // ignore
                        }

                        // Последний шанс: Enter (часто открывает выбранное письмо в таблицах/списках)
                        try {
                            await this.browser.pressKey("Enter");
                            await this.browser.wait(350);
                            afterUrl = await this.browser.getCurrentUrl();
                            afterHtml = this.normalizeForDiff(await this.browser.getPageContent());
                            if (afterHtml !== beforeHtml) {
                                return {
                                    success: true,
                                    message: `✅ Кликнул на текст "${cleanedText}". Первичный клик не изменил страницу, применил fallback: Enter. URL: ${afterUrl}`,
                                } as any;
                            }
                        } catch {
                            // ignore
                        }

                        return {
                            success: false,
                            message: `⚠️ click_text без эффекта: "${cleanedText}" (страница не изменилась)`,
                            error: "NO_EFFECT",
                        } as any;
                    }

                    // 3) Yahoo message view: Next/Prev через шорткаты, если остались в письме и команда “следующее/предыдущее”
                    if (this.isYahooMailMessage(beforeUrl) && this.isYahooMailMessage(afterUrl)) {
                        if (this.isNextMessageIntent(cleanedText)) {
                            try {
                                await this.browser.pressKey("ArrowRight");
                                await this.browser.wait(350);
                                const url2 = await this.browser.getCurrentUrl();
                                if (url2 !== afterUrl) {
                                    return { success: true, message: `✅ Next message через ArrowRight. URL: ${url2}` } as any;
                                }
                            } catch {}
                            return { success: false, message: `⚠️ Next message не сработал (нет перехода)`, error: "NO_EFFECT" } as any;
                        }

                        if (this.isPrevMessageIntent(cleanedText)) {
                            try {
                                await this.browser.pressKey("ArrowLeft");
                                await this.browser.wait(350);
                                const url2 = await this.browser.getCurrentUrl();
                                if (url2 !== afterUrl) {
                                    return { success: true, message: `✅ Previous message через ArrowLeft. URL: ${url2}` } as any;
                                }
                            } catch {}
                            return { success: false, message: `⚠️ Previous message не сработал (нет перехода)`, error: "NO_EFFECT" } as any;
                        }
                    }

                    return { success: true, message: `✅ Кликнул на текст "${cleanedText}"` } as any;
                }

                case "type": {
                    if (!input?.selector) {
                        return { success: false, message: "Failed to type", error: "Missing input.selector" } as any;
                    }
                    if (typeof input?.text !== "string") {
                        return { success: false, message: "Failed to type", error: "Missing input.text" } as any;
                    }
                    await this.browser.type(String(input.selector), input.text);
                    await this.browser.wait(120);
                    return { success: true, message: `✅ Ввел текст в ${String(input.selector)}` } as any;
                }

                case "press_key": {
                    if (!input?.key) {
                        return { success: false, message: "press_key failed", error: "Missing input.key" } as any;
                    }
                    await this.browser.pressKey(String(input.key));
                    await this.browser.wait(150);
                    return { success: true, message: `✅ Нажал ${String(input.key)}` } as any;
                }

                case "scroll": {
                    if (!input?.direction) {
                        return { success: false, message: "Scroll failed", error: "Missing input.direction" } as any;
                    }
                    await this.browser.scroll(input.direction as "up" | "down", Number(input.amount ?? 500));
                    await this.browser.wait(150);
                    return {
                        success: true,
                        message: `✅ Скролил ${String(input.direction)} на ${Number(input.amount ?? 500)}px`,
                    } as any;
                }

                case "scroll_container": {
                    if (!input?.direction) {
                        return { success: false, message: "scroll_container failed", error: "Missing input.direction" } as any;
                    }
                    await this.browser.scrollContainer(input.direction as "up" | "down", Number(input.amount ?? 300));
                    await this.browser.wait(150);
                    return {
                        success: true,
                        message: `✅ Скролил контейнер (${String(input.direction)}) на ${Number(input.amount ?? 300)}px`,
                    } as any;
                }

                case "wait": {
                    if (!input?.selector) {
                        return { success: false, message: "Element not found", error: "Missing input.selector" } as any;
                    }
                    await this.browser.waitForElement(String(input.selector), Number(input.timeout ?? 5000));
                    return { success: true, message: `✅ Дождался ${String(input.selector)}` } as any;
                }

                case "get_screenshot": {
                    const screenshot = await this.browser.screenshot(false);
                    return { success: true, message: "✅ Скриншот получен", screenshot } as any;
                }

                case "get_text": {
                    const content = await this.browser.getPageContent();
                    const text = String(content ?? "")
                        .replace(/<script[\s\S]*?<\/script>/gi, " ")
                        .replace(/<style[\s\S]*?<\/style>/gi, " ")
                        .replace(/<[^>]+>/g, " ")
                        .replace(/\s+/g, " ")
                        .trim();
                    return { success: true, message: "✅ Текст получен", data: { text: text.slice(0, 12000) } } as any;
                }

                case "search_on_page": {
                    if (!input?.query) {
                        return { success: false, message: "search_on_page failed", error: "Missing input.query" } as any;
                    }
                    const verify = input?.verify !== false;
                    const data = await this.browser.searchOnPage(String(input.query), verify);
                    return { success: true, message: `✅ Поиск: ${String(input.query)}`, data } as any;
                }

                case "go_back": {
                    try {
                        await this.browser.goBack();
                        return { success: true, message: "✅ Вернулся назад" } as any;
                    } catch {
                        return {
                            success: false,
                            message: "⚠️ go_back не сработал: history пустая или переход заблокирован",
                            error: "GO_BACK_FAILED",
                        } as any;
                    }
                }

                case "close_tab": {
                    await this.browser.closeCurrentTab();
                    return { success: true, message: "✅ Вкладка закрыта" } as any;
                }

                default:
                    return { success: false, message: `Unknown tool: ${toolName}`, error: "UNKNOWN_TOOL" } as any;
            }
        } catch (e: any) {
            return { success: false, message: `Error in tool ${toolName}`, error: String(e?.message ?? e) } as any;
        }
    }
}
