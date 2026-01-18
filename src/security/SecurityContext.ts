// src/security/SecurityContext.ts

import readline from "readline";

export type SecurityBridge = {
    registerSecurityHandler: (handler: (answer: string) => void) => void;
    clearSecurityHandler: () => void;
};

export class SecurityLayer {
    constructor(
        // rl оставляем, даже если сейчас не используем напрямую — полезно для будущего
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        private rl: readline.Interface,
        private bridge: SecurityBridge
    ) {}

    private allowMailSpamWithoutConfirm(): boolean {
        return String(process.env.ALLOW_MAIL_MARK_SPAM_WITHOUT_CONFIRM ?? "false").toLowerCase() === "true";
    }

    isDestructive(toolName: string, input: any): boolean {
        const name = String(toolName ?? "").toLowerCase();
        const s = JSON.stringify(input ?? {}).toLowerCase();

        // Всегда требуем подтверждение для реально опасных вещей (не зависят от сценария)
        const alwaysDangerousKw = [
            "оплат",
            "pay",
            "submit",
            "send",
            "отправ",
            "оформ",
            "checkout",
            "подтверд",
            "confirm",
            "опубликов",
            "publish",
        ];

        // Mail-only: “спам” можно разрешить без подтверждения отдельным флагом
        const mailSpamKw = ["спам", "spam", "report spam", "пожаловаться на спам"];

        // Остальные destructive удаления оставляем как раньше (чтобы “еда” и т.п. не сломать)
        const deleteKw = ["удал", "delete", "remove", "trash", "корзин"];

        if (name === "click" || name === "click_text") {
            if (alwaysDangerousKw.some((kw) => s.includes(kw))) return true;

            // Разрешаем “Спам” без подтверждения только при env-флаге
            if (mailSpamKw.some((kw) => s.includes(kw))) {
                return !this.allowMailSpamWithoutConfirm();
            }

            // Удаление/корзина по-прежнему destructive (чтобы не ломать другие домены)
            if (deleteKw.some((kw) => s.includes(kw))) return true;

            return false;
        }

        return false;
    }

    async requestConfirmation(toolName: string, input: any, reason: string): Promise<boolean> {
        console.log("\n╔════════════════════════════════════════════════════════════╗");
        console.log("║ ⚠️ НУЖНО ПОДТВЕРЖДЕНИЕ ПОЛЬЗОВАТЕЛЯ                         ║");
        console.log("╚════════════════════════════════════════════════════════════╝\n");

        console.log(`📋 Действие: ${toolName}`);
        console.log(`📝 Причина: ${reason}`);
        console.log("💾 Параметры:", input);
        console.log("\nВыполнить? (yes/no, да/нет)\n");

        return await new Promise((resolve) => {
            this.bridge.registerSecurityHandler((answerRaw: string) => {
                const a = String(answerRaw ?? "").trim().toLowerCase();
                const yes = a === "y" || a === "yes" || a === "да" || a === "д" || a === "ага";
                const no = a === "n" || a === "no" || a === "нет" || a === "н";

                this.bridge.clearSecurityHandler();

                if (yes) return resolve(true);
                if (no) return resolve(false);

                return resolve(false);
            });
        });
    }
}
