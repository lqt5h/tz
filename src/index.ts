// src/index.ts

import dotenv from "dotenv";
import readline from "readline";

import { BrowserController } from "./controllers/BrowserController";
import { MainAgent } from "./agents/MainAgent";
import { PageAnalyzer } from "./tools/PageAnalyzer";
import { ToolExecutor } from "./tools/ToolExecutor";

dotenv.config({ path: ".env.local" });

function normalizeUserInput(raw: string): string {
    return String(raw ?? "")
        .replace(/\r?\n/g, " ")
        .replace(/^\s*>+\s*/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

async function main() {
    console.log("\n╔════════════════════════════════════════════════════════════════╗");
    console.log("║ AI Browser Agent (Z.AI)                                        ║");
    console.log("║ Управляй браузером через простой чат                           ║");
    console.log("╚════════════════════════════════════════════════════════════════╝\n");

    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: true,
        historySize: 0,
    });

    const browser = new BrowserController();
    let agent: MainAgent | null = null;

    let busy = false;
    let warnedBusy = false;

    const pasteDebounceMs = Number(process.env.PASTE_DEBOUNCE_MS ?? 180);
    let pendingLines: string[] = [];
    let pendingTimer: NodeJS.Timeout | null = null;

    let shuttingDown = false;
    let securityInputHandler: ((answer: string) => void) | null = null;

    const shutdown = async () => {
        if (shuttingDown) return;
        shuttingDown = true;

        if (pendingTimer) {
            clearTimeout(pendingTimer);
            pendingTimer = null;
        }

        try {
            rl.removeAllListeners("line");
        } catch {}

        try {
            await browser.close();
        } catch {}

        try {
            rl.close();
        } catch {}

        process.exit(0);
    };

    process.on("SIGINT", async () => {
        console.log("\n👋 До свидания!");
        await shutdown();
    });

    const flushPending = async () => {
        if (pendingTimer) {
            clearTimeout(pendingTimer);
            pendingTimer = null;
        }

        if (!pendingLines.length) return;

        const joined = pendingLines.join("\n");
        pendingLines = [];
        await runTask(joined);
    };

    const runTask = async (taskRaw: string) => {
        const input = normalizeUserInput(taskRaw);

        if (!input) {
            rl.prompt();
            return;
        }

        if (input.toLowerCase() === "exit") {
            console.log("\n👋 До свидания!");
            await shutdown();
            return;
        }

        if (!agent) {
            console.error("❌ Агент не инициализирован (agent=null).");
            rl.prompt();
            return;
        }

        // если агент уже выполняет задачу — буферизуем
        if (busy) {
            pendingLines.push(input);

            if (!warnedBusy) {
                console.log("⏳ Агент занят — ввод сохранён и будет выполнен после завершения текущей задачи.");
                warnedBusy = true;
            }

            if (pendingTimer) clearTimeout(pendingTimer);
            pendingTimer = setTimeout(() => {
                flushPending().catch((e) => console.error("❌ Ошибка:", e));
            }, pasteDebounceMs);

            rl.prompt();
            return;
        }

        warnedBusy = false;
        busy = true;

        try {
            const result = agent.isAwaitingUser()
                ? await agent.continueWithUserInput(input)
                : await agent.executeTask(input);

            console.log("\n✅ Результат:");
            console.log(result);
            console.log("\n" + "=".repeat(70) + "\n");
        } catch (e) {
            console.error("❌ Ошибка выполнения:", e);
        } finally {
            busy = false;
            if (pendingLines.length) {
                flushPending().catch((e) => console.error("❌ Ошибка:", e));
            } else {
                rl.prompt();
            }
        }
    };

    try {
        console.log("🔄 Инициализирую браузер...");
        await browser.initialize();

        const analyzer = new PageAnalyzer(browser);

        const executor = new ToolExecutor(browser, rl, {
            registerSecurityHandler: (handler: (answer: string) => void) => {
                securityInputHandler = handler;
            },
            clearSecurityHandler: () => {
                securityInputHandler = null;
            },
        });

        agent = new MainAgent(browser, analyzer, executor);

        rl.setPrompt("🎯 Введи задачу (или 'exit' для выхода):\n> ");
        rl.prompt();

        rl.on("line", (line) => {
            if (shuttingDown) return;

            const raw = String(line ?? "");

            // если security-layer ждёт ответ
            if (securityInputHandler) {
                const handler = securityInputHandler;
                securityInputHandler = null;
                handler(raw.trim());
                return;
            }

            runTask(raw).catch((e) => console.error("❌ Ошибка:", e));
        });
    } catch (e) {
        console.error("❌ Критическая ошибка:", e);
        await shutdown();
    }
}

main().catch((e) => {
    console.error("❌ Критическая ошибка:", e);
    process.exit(1);
});
