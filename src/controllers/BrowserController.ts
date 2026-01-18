// src/controllers/BrowserController.ts

import { Browser, BrowserContext, Page, chromium, Locator } from "playwright";
import path from "path";

type LoadState = "load" | "domcontentloaded" | "networkidle";

export class BrowserController {
    private browser: Browser | null = null;
    private context: BrowserContext | null = null;
    private page: Page | null = null;

    // NEW: последняя “нормальная” вкладка (не about:blank)
    private lastGoodPage: Page | null = null;

    private contextClosed = true;
    private userDataDir = path.resolve("browser_profile");

    private headless = process.env.HEADLESS === "true";
    private defaultTimeoutMs = Number(process.env.PW_TIMEOUT_MS ?? 8000);
    private defaultNavTimeoutMs = Number(process.env.PW_NAV_TIMEOUT_MS ?? 20000);
    private clickTextTimeoutMs = Number(process.env.CLICK_TEXT_TIMEOUT_MS ?? 12000);

    async initialize(): Promise<void> {
        await this.ensureContext();
        await this.ensurePage();
    }

    private isBlankUrl(url: string): boolean {
        const u = String(url || "").trim().toLowerCase();
        return u === "" || u === "about:blank" || u.startsWith("chrome://") || u.startsWith("edge://");
    }

    private attachContextHandlers(context: BrowserContext) {
        this.contextClosed = false;

        context.on("close", () => {
            this.contextClosed = true;
            this.page = null;
            this.lastGoodPage = null;
            this.browser = null;
            this.context = null;
        });

        // IMPORTANT:
        // - about:blank вкладки НЕ закрываем (иначе “плюсик” будет “не работать”)
        // - но и НЕ переключаем active page агента на about:blank
        context.on("page", async (p) => {
            this.applyTimeouts(p);

            // иногда новый tab сначала about:blank — дадим чуть времени
            try {
                await p.waitForTimeout(50);
            } catch {}

            let url = "";
            try {
                url = p.url();
            } catch {}

            if (this.isBlankUrl(url)) {
                return; // не перехватываем управление, но вкладку оставляем пользователю
            }

            this.page = p;
            this.lastGoodPage = p;

            try {
                await p.bringToFront();
            } catch {}
        });
    }

    private applyTimeouts(page: Page) {
        page.setDefaultTimeout(this.defaultTimeoutMs);
        page.setDefaultNavigationTimeout(this.defaultNavTimeoutMs);
    }

    private async ensureContext(): Promise<BrowserContext> {
        if (this.context && !this.contextClosed) return this.context;

        const ctx = await chromium.launchPersistentContext(this.userDataDir, {
            headless: this.headless,
        });

        this.context = ctx;
        this.browser = ctx.browser();
        this.attachContextHandlers(ctx);
        return ctx;
    }

    private async ensurePage(): Promise<Page> {
        const ctx = await this.ensureContext();

        // 1) текущая page валидна и не blank
        if (this.page && !this.page.isClosed()) {
            const u = this.page.url();
            if (!this.isBlankUrl(u)) return this.page;
        }

        const alivePages = ctx.pages().filter((p) => !p.isClosed());

        // 2) выбираем последнюю НЕ blank вкладку
        const nonBlank = alivePages.filter((p) => {
            try {
                return !this.isBlankUrl(p.url());
            } catch {
                return false;
            }
        });

        if (nonBlank.length > 0) {
            this.page = nonBlank[nonBlank.length - 1];
            this.lastGoodPage = this.page;
            this.applyTimeouts(this.page);
            try {
                await this.page.bringToFront();
            } catch {}
            return this.page;
        }

        // 3) fallback: lastGoodPage
        if (this.lastGoodPage && !this.lastGoodPage.isClosed()) {
            this.page = this.lastGoodPage;
            this.applyTimeouts(this.page);
            try {
                await this.page.bringToFront();
            } catch {}
            return this.page;
        }

        // 4) иначе создаём новую страницу
        this.page = await ctx.newPage();
        this.applyTimeouts(this.page);
        return this.page;
    }

    async getPage(): Promise<Page> {
        return await this.ensurePage();
    }

    async getCurrentUrl(): Promise<string> {
        const page = await this.ensurePage();
        return page.url();
    }

    async navigateTo(url: string): Promise<void> {
        const page = await this.ensurePage();
        await page.goto(url, { waitUntil: "domcontentloaded" });
    }

    async wait(ms: number): Promise<void> {
        const page = await this.ensurePage();
        await page.waitForTimeout(ms);
    }

    async waitForLoadState(state: LoadState = "domcontentloaded", timeout = 15000): Promise<void> {
        const page = await this.ensurePage();
        await page.waitForLoadState(state, { timeout });
    }

    async screenshot(fullPage = false): Promise<string> {
        const page = await this.ensurePage();
        const quality = Number(process.env.SCREENSHOT_JPEG_QUALITY ?? 60);

        const buf = await page.screenshot({
            fullPage,
            type: "jpeg",
            quality: Math.max(20, Math.min(quality, 90)),
        });

        return buf.toString("base64");
    }

    async click(selector: string): Promise<void> {
        const page = await this.ensurePage();
        await page.click(selector);
    }

    private normalizeTextVariants(text: string): string[] {
        const uniq = new Set<string>();
        const push = (s: string) => {
            const t = (s ?? "").replace(/\s+/g, " ").trim();
            if (t) uniq.add(t);
        };

        push(text);

        const normalized = String(text)
            .replace(/[«»"”“]/g, " ")
            .replace(/[‐‑‒–—―-]/g, " ")
            .replace(/\s+/g, " ")
            .trim();

        push(normalized);

        const tokens = normalized
            .split(" ")
            .map((t) => t.trim())
            .filter((t) => t.length >= 4)
            .slice(0, 6);

        for (const tok of tokens) push(tok);

        return Array.from(uniq);
    }

    private async tryRoleClick(loc: Locator, timeout: number): Promise<boolean> {
        try {
            if ((await loc.count()) <= 0) return false;
            const enabled = await loc.isEnabled({ timeout });
            if (!enabled) return false;
            await loc.click({ timeout });
            return true;
        } catch {
            return false;
        }
    }

    async clickText(text: string, exact = false): Promise<void> {
        const page = await this.ensurePage();
        const candidates = this.normalizeTextVariants(text);
        let lastErr: any = null;

        for (const candidate of candidates) {
            try {
                const roles: Array<"button" | "link" | "checkbox" | "radio" | "option"> = [
                    "button",
                    "link",
                    "checkbox",
                    "radio",
                    "option",
                ];

                for (const role of roles) {
                    const loc = page
                        .getByRole(role, { name: candidate, exact: exact && candidate === text })
                        .first();
                    const ok = await this.tryRoleClick(loc, this.clickTextTimeoutMs);
                    if (ok) return;
                }

                const loc = page.getByText(candidate, { exact: exact && candidate === text }).first();

                try {
                    await loc.scrollIntoViewIfNeeded({ timeout: this.clickTextTimeoutMs });
                } catch {
                    await page.evaluate(() => (globalThis as any).scrollBy(0, 400));
                    await loc.scrollIntoViewIfNeeded({ timeout: this.clickTextTimeoutMs });
                }

                const ok = await loc.evaluate((node: any) => {
                    const el: any = node;
                    const clickable: any =
                        el?.closest?.(
                            [
                                "button",
                                "a",
                                "label",
                                "[role='button']",
                                "[role='link']",
                                "[role='radio']",
                                "[role='checkbox']",
                                "[role='option']",
                            ].join(",")
                        ) ?? el;

                    const ariaDisabled = (clickable?.getAttribute?.("aria-disabled") ?? "").toString();
                    const disabledAttr = clickable?.getAttribute?.("disabled");
                    const disabledProp = clickable?.disabled === true;

                    if (disabledProp || ariaDisabled === "true" || disabledAttr !== null) return false;

                    if (typeof clickable?.click === "function") {
                        clickable.click();
                        return true;
                    }
                    return false;
                });

                if (ok) return;

                throw new Error(`Target "${candidate}" looks disabled or not clickable`);
            } catch (e) {
                lastErr = e;
            }
        }

        throw lastErr ?? new Error(`clickText failed: "${text}"`);
    }

    // Устойчивый ввод: fill -> fallback click/selectAll/type
    async type(selector: string, text: string): Promise<void> {
        const page = await this.ensurePage();
        const loc = page.locator(selector).first();

        try {
            await loc.fill(text, { timeout: 2500 });
            return;
        } catch {}

        await loc.click({ timeout: 6000 });
        try {
            await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
        } catch {}
        await page.keyboard.type(text, { delay: 10 });
    }

    async pressKey(key: string): Promise<void> {
        const page = await this.ensurePage();
        await page.press("body", key);
    }

    async waitForElement(selector: string, timeout = 5000): Promise<void> {
        const page = await this.ensurePage();
        await page.waitForSelector(selector, { timeout });
    }

    async scroll(direction: "up" | "down", amount = 500): Promise<void> {
        const page = await this.ensurePage();
        await page.evaluate(
            ({ dir, amt }) => {
                (globalThis as any).scrollBy(0, dir === "down" ? amt : -amt);
            },
            { dir: direction, amt: amount }
        );
    }

    async scrollContainer(direction: "up" | "down", amount = 300): Promise<void> {
        const page = await this.ensurePage();
        await page.evaluate(
            ({ dir, amt }) => {
                const g: any = globalThis as any;
                const doc: any = g.document as any;

                const candidates: any[] = Array.from(
                    doc.querySelectorAll(
                        [
                            "[role='dialog']",
                            "[role='alertdialog']",
                            ".modal",
                            ".dialog",
                            "[class*='modal']",
                            "[class*='popup']",
                            "[class*='overlay']",
                        ].join(",")
                    ) || []
                );

                let scrollable: any = null;

                for (const el of candidates) {
                    const cs = g.getComputedStyle(el);
                    const overflowY = cs?.overflowY ?? "";
                    const hasScroll = overflowY === "auto" || overflowY === "scroll";
                    const rect = el.getBoundingClientRect();
                    const visible = rect.width > 0 && rect.height > 0;

                    if (visible && hasScroll && el.scrollHeight > el.clientHeight) {
                        scrollable = el;
                        break;
                    }
                }

                if (!scrollable) g.scrollBy(0, dir === "down" ? amt : -amt);
                else scrollable.scrollBy(0, dir === "down" ? amt : -amt);
            },
            { dir: direction, amt: amount }
        );
    }

    async getPageContent(): Promise<string> {
        const page = await this.ensurePage();
        return await page.content();
    }

    async getPageText(): Promise<string> {
        const page = await this.ensurePage();
        try {
            return await page.evaluate(() => (document.body?.innerText ?? "").toString());
        } catch {
            const html = await page.content();
            return String(html ?? "");
        }
    }

    private normalizePageTextForDiff(s: string): string {
        return String(s ?? "")
            .replace(/\s+/g, " ")
            .replace(/\u00a0/g, " ")
            .trim()
            .toLowerCase()
            .slice(0, 5000);
    }

    async searchOnPage(
        query: string,
        verify = true
    ): Promise<{ changed: boolean; beforeSample: string; afterSample: string }> {
        const page = await this.ensurePage();

        const before = this.normalizePageTextForDiff(await this.getPageText());
        const beforeSample = before.slice(0, 600);

        const searchLocators = [
            page.getByRole("searchbox").first(),
            page.getByRole("combobox").first(),
            page.locator("input[type='search']").first(),
            page.locator("input[placeholder*='поиск' i], input[aria-label*='поиск' i]").first(),
            page.locator("input[placeholder*='search' i], input[aria-label*='search' i]").first(),
        ];

        let used = false;

        for (const loc of searchLocators) {
            try {
                if (!(await loc.count())) continue;
                if (!(await loc.isVisible({ timeout: 400 }))) continue;

                await loc.click({ timeout: 1200 });
                try {
                    await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
                } catch {}
                await page.keyboard.type(query, { delay: 10 });
                await page.keyboard.press("Enter");
                used = true;
                break;
            } catch {}
        }

        if (!used) {
            try {
                await page.keyboard.press(process.platform === "darwin" ? "Meta+F" : "Control+F");
                await page.keyboard.type(query, { delay: 10 });
                await page.keyboard.press("Enter");
            } catch {}
        }

        await page.waitForTimeout(250);

        const after = this.normalizePageTextForDiff(await this.getPageText());
        const afterSample = after.slice(0, 600);

        if (!verify) return { changed: true, beforeSample, afterSample };
        return { changed: after !== before, beforeSample, afterSample };
    }

    async goBack(): Promise<void> {

        const page = await this.ensurePage();

        const before = page.url();

        await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => null);

        await page.waitForTimeout(400);

        const after = page.url();

        if (after === before) throw new Error("GO_BACK_FAILED");

    }

    async closeCurrentTab(): Promise<void> {
        const ctx = await this.ensureContext();
        const page = await this.ensurePage();

        try {
            await page.close({ runBeforeUnload: true });
        } catch {}

        const alivePages = ctx.pages().filter((p) => !p.isClosed());
        const nonBlank = alivePages.filter((p) => {
            try {
                return !this.isBlankUrl(p.url());
            } catch {
                return false;
            }
        });

        this.page = nonBlank.length ? nonBlank[nonBlank.length - 1] : alivePages[alivePages.length - 1] ?? null;

        if (this.page && !this.page.isClosed()) {
            this.applyTimeouts(this.page);
            try {
                await this.page.bringToFront();
            } catch {}
        }
    }

    async close(): Promise<void> {
        try {
            if (this.context && !this.contextClosed) {
                await this.context.close();
            }
        } catch {}

        try {
            if (this.browser) {
                await this.browser.close();
            }
        } catch {}

        this.contextClosed = true;
        this.page = null;
        this.lastGoodPage = null;
        this.browser = null;
        this.context = null;
    }
}