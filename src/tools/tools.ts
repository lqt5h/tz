// src/tools/tools.ts

export const tools: any[] = [
    {
        type: "function",
        function: {
            name: "navigate",
            description: "Переходит на URL в браузере.",
            parameters: {
                type: "object",
                properties: {
                    url: { type: "string", description: "Полный URL (https://...)" },
                },
                required: ["url"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "analyze_page",
            description: "Анализирует текущую страницу и возвращает структурированное описание.",
            parameters: { type: "object", properties: {}, required: [] },
        },
    },
    {
        type: "function",
        function: {
            name: "click",
            description: "Кликает по CSS/Playwright селектору.",
            parameters: {
                type: "object",
                properties: { selector: { type: "string", description: "CSS selector" } },
                required: ["selector"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "click_text",
            description: "Кликает по видимому тексту (предпочтительно).",
            parameters: {
                type: "object",
                properties: {
                    text: { type: "string", description: "Видимый текст элемента" },
                    exact: { type: "boolean", description: "Точное совпадение (true/false)" },
                },
                required: ["text"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "type",
            description: "Вводит текст в поле ввода по селектору.",
            parameters: {
                type: "object",
                properties: {
                    selector: { type: "string", description: "CSS selector поля" },
                    text: { type: "string", description: "Текст для ввода" },
                },
                required: ["selector", "text"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "press_key",
            description: "Нажимает клавишу (Enter, Escape и т.д.)",
            parameters: {
                type: "object",
                properties: { key: { type: "string", description: "Клавиша" } },
                required: ["key"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "scroll",
            description: "Скролит страницу вверх/вниз.",
            parameters: {
                type: "object",
                properties: {
                    direction: { type: "string", enum: ["up", "down"], description: "Направление" },
                    amount: { type: "number", description: "Пиксели (по умолчанию 500)" },
                },
                required: ["direction"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "scroll_container",
            description:
                "Скролит внутри модалки/диалога (если есть), иначе скролит страницу. Нужно для списков опций в комбо.",
            parameters: {
                type: "object",
                properties: {
                    direction: { type: "string", enum: ["up", "down"], description: "Направление" },
                    amount: { type: "number", description: "Пиксели (по умолчанию 300)" },
                },
                required: ["direction"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "wait",
            description: "Ждёт появления элемента на странице.",
            parameters: {
                type: "object",
                properties: {
                    selector: { type: "string", description: "CSS selector" },
                    timeout: { type: "number", description: "Таймаут в мс" },
                },
                required: ["selector"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "get_screenshot",
            description: "Снимает скриншот страницы (base64).",
            parameters: { type: "object", properties: {}, required: [] },
        },
    },
    {
        type: "function",
        function: {
            name: "get_text",
            description: "Извлекает текст страницы (без HTML).",
            parameters: { type: "object", properties: {}, required: [] },
        },
    },
    {
        type: "function",
        function: {
            name: "search_on_page",
            description:
                "Находит поле поиска на странице (searchbox/combobox/input[type=search] или placeholder/aria-label с 'поиск/search'), вводит запрос и жмёт Enter. Возвращает информацию, изменился ли текст страницы (грубая проверка). Используй вместо бесконечного скролла, чтобы найти позиции в меню ресторана.",
            parameters: {
                type: "object",
                properties: {
                    query: { type: "string", description: "Что искать (например: 'картошка фри')" },
                    verify: { type: "boolean", description: "Проверить, что результаты изменились (по умолчанию true)" },
                },
                required: ["query"],
            },
        },
    },

    // NEW: recovery tools (universal, no selectors)
    {
        type: "function",
        function: {
            name: "go_back",
            description: "Возвращается на предыдущую страницу (history back).",
            parameters: { type: "object", properties: {}, required: [] },
        },
    },
    {
        type: "function",
        function: {
            name: "close_tab",
            description: "Закрывает текущую вкладку и переключается на предыдущую активную.",
            parameters: { type: "object", properties: {}, required: [] },
        },
    },
];
