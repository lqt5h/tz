// src/security/ContextManager.ts

type Msg = any;

export class ContextManager {
    // Очень простая компактация: держим последние N сообщений
    compact(history: Msg[], limit: number = Number(process.env.HISTORY_LIMIT ?? 24)): Msg[] {
        if (!Array.isArray(history)) return [];
        if (history.length <= limit) return history;
        return history.slice(history.length - limit);
    }
}
