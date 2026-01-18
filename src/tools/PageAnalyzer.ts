// src/tools/PageAnalyzer.ts

import { BrowserController } from "../controllers/BrowserController";

export interface PageElement {
    type: "button" | "link" | "input" | "toggle" | "item";
    text?: string;
    selector: string;
    placeholder?: string;
    href?: string;
    visible: boolean;
    enabled?: boolean;
    disabledReason?: string;

    // Extra metadata (non-breaking; used mainly for mail/list UIs)
    meta?: {
        unread?: boolean;
    };
}

export interface PageSignals {
    minOrderRemaining?: number;

    requiredChoiceDetected?: boolean;
    requiredChoiceGroups?: string[];

    comboDetected?: boolean;
    comboItems?: string[];

    proceedDisabled?: boolean;
    proceedButtons?: { text: string; selector: string; disabledReason?: string }[];

    // Generic list/mail hints
    itemsDetected?: number;
    unreadDetected?: number;
}

export interface PageAnalysis {
    url: string;
    title: string;

    buttons: PageElement[];
    toggles: PageElement[];
    inputs: PageElement[];
    links: PageElement[];

    // NEW
    items: PageElement[];

    alerts: string[];
    signals: PageSignals;

    mainText: string;
    pageStructure: string;
}

export class PageAnalyzer {
    constructor(private browser: BrowserController) {}

    async analyzePage(): Promise<PageAnalysis> {
        try {
            const html = await this.browser.getPageContent();
            const url = await this.browser.getCurrentUrl();
            const title = this.extractTitle(html);

            const extracted = await this.extractPageData();

            const structure = this.generateStructureDescription(
                extracted.buttons,
                extracted.toggles,
                extracted.inputs,
                extracted.links,
                extracted.items,
                extracted.alerts,
                extracted.signals,
                title
            );

            return {
                url,
                title,
                buttons: extracted.buttons,
                toggles: extracted.toggles,
                inputs: extracted.inputs,
                links: extracted.links,
                items: extracted.items,
                alerts: extracted.alerts,
                signals: extracted.signals,
                mainText: this.extractMainText(html),
                pageStructure: structure,
            };
        } catch (e) {
            console.error("Error analyzing page:", e);
            return {
                url: "unknown",
                title: "Error",
                buttons: [],
                toggles: [],
                inputs: [],
                links: [],
                items: [],
                alerts: [],
                signals: {},
                mainText: "Failed to analyze page",
                pageStructure: "Page analysis failed",
            };
        }
    }

    private async extractPageData(): Promise<{
        buttons: PageElement[];
        toggles: PageElement[];
        inputs: PageElement[];
        links: PageElement[];
        items: PageElement[];
        alerts: string[];
        signals: PageSignals;
    }> {
        const page = await this.browser.getPage();

        return await page.evaluate(() => {
            const g: any = globalThis as any;
            const doc: any = g.document as any;

            const buttons: PageElement[] = [];
            const toggles: PageElement[] = [];
            const links: PageElement[] = [];
            const inputs: PageElement[] = [];
            const items: PageElement[] = [];
            const alerts: string[] = [];
            const signals: PageSignals = {};

            const seen = new Set<string>();

            const clean = (s: string) => (s || "").replace(/\s+/g, " ").trim();
            const take = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);
            const attr = (el: any, name: string) => (el?.getAttribute?.(name) ?? "").toString();

            const isVisible = (el: any): boolean => {
                if (!el) return false;

                const rect = el?.getBoundingClientRect?.() ?? {
                    width: 0,
                    height: 0,
                    top: 0,
                    left: 0,
                    bottom: 0,
                    right: 0,
                };

                const cs = g.getComputedStyle?.(el);
                const display = cs?.display ?? "block";
                const visibility = cs?.visibility ?? "visible";
                const opacity = Number(cs?.opacity ?? "1");

                // viewport heuristic to reduce offscreen noise
                const vh = Math.max(1, g.innerHeight || 0);
                const vw = Math.max(1, g.innerWidth || 0);
                const inViewport =
                    rect.bottom >= -10 && rect.right >= -10 && rect.top <= vh + 10 && rect.left <= vw + 10;

                return (
                    rect.width > 0 &&
                    rect.height > 0 &&
                    display !== "none" &&
                    visibility !== "hidden" &&
                    opacity > 0 &&
                    inViewport
                );
            };

            const isDisabled = (el: any): { disabled: boolean; reason?: string } => {
                if (!el) return { disabled: false };

                const ariaDisabled = attr(el, "aria-disabled");
                const disabledAttrPresent = el?.getAttribute?.("disabled") != null;
                const disabledProp = el?.disabled === true;

                const cs = g.getComputedStyle?.(el);
                const pointerEvents = cs?.pointerEvents ?? "";
                const opacity = Number(cs?.opacity ?? "1");

                const disabled =
                    disabledProp ||
                    ariaDisabled === "true" ||
                    disabledAttrPresent ||
                    pointerEvents === "none" ||
                    opacity === 0;

                if (!disabled) return { disabled: false };

                const reason =
                    (disabledProp ? "disabled=true" : "") ||
                    (ariaDisabled === "true" ? "aria-disabled=true" : "") ||
                    (disabledAttrPresent ? "disabled attr" : "") ||
                    (pointerEvents === "none" ? "pointer-events:none" : "") ||
                    (opacity === 0 ? "opacity:0" : "") ||
                    "disabled";

                return { disabled: true, reason };
            };

            const stableSelector = (el: any): string => {
                if (!el) return "unknown";

                if (el.id) return `#${el.id}`;

                // Prefer stable data-* attributes (generic, not hardcoded to any one site)
                const stableDataAttrs = [
                    "data-message-id",
                    "data-thread-id",
                    "data-uid",
                    "data-id",
                    "data-key",
                    "data-testid",
                    "data-qa",
                    "data-test-id",
                ];

                for (const a of stableDataAttrs) {
                    const v = attr(el, a);
                    if (!v) continue;
                    const tag = (el.tagName || "div").toLowerCase();
                    return `${tag}[${a}="${v}"]`;
                }

                const name = attr(el, "name");
                if (name) return `${(el.tagName || "input").toLowerCase()}[name="${name}"]`;

                const aria = attr(el, "aria-label");
                if (aria) return `${(el.tagName || "div").toLowerCase()}[aria-label="${aria}"]`;

                // HH.ru и многие SPA используют placeholder как главный идентификатор поля (например: "Сопроводительное письмо").
                const tag = (el.tagName || "div").toLowerCase();
                const placeholder = attr(el, "placeholder");
                if ((tag === "textarea" || tag === "input") && placeholder) {
                    const safe = placeholder.replace(/"/g, '\"');
                    return `${tag}[placeholder="${safe}"]`;
                }

                const href = (el?.tagName || "").toLowerCase() === "a" ? attr(el, "href") : "";
                if (href) return `a[href="${href}"]`;

                const className = typeof el.className === "string" ? el.className : "";
                const classes = className
                    .split(" ")
                    .map((x: string) => x.trim())
                    .filter((x: string) => x && !x.startsWith("ng-"))
                    .slice(0, 2)
                    .join(".");

                if (classes) return `${(el.tagName || "div").toLowerCase()}.${classes}`;

                return (el.tagName || "div").toLowerCase();
            };

            const bestLabel = (el: any): string => {
                const t = clean((el as any)?.textContent || "");
                if (t) return take(t, 120);

                const aria = clean(attr(el, "aria-label") || attr(el, "title"));
                if (aria) return take(aria, 120);

                const value = clean(attr(el, "value"));
                if (value) return take(value, 80);

                return "";
            };

            const looksUnread = (el: any): boolean => {
                try {
                    const aria = (attr(el, "aria-label") || "").toLowerCase();
                    const cls = (typeof el.className === "string" ? el.className : "").toLowerCase();
                    const hint = `${aria} ${cls}`;

                    // common “unread” markers (generic; multilingual)
                    if (/(unread|не\s*прочит|непрочит|new\s*message|new\b|новое|новые)/i.test(hint)) return true;

                    // style-based heuristic: unread is often bold
                    const cs = g.getComputedStyle?.(el);
                    const fwRaw = (cs?.fontWeight ?? "400").toString();
                    const fw = Number(fwRaw.replace(/\D/g, "")) || (fwRaw === "bold" ? 700 : 400);
                    if (fw >= 600) return true;

                    // check for bold descendants (subject/sender)
                    const bold = el?.querySelector?.("b,strong,[style*='font-weight']");
                    if (bold) {
                        const cs2 = g.getComputedStyle?.(bold);
                        const fwRaw2 = (cs2?.fontWeight ?? "400").toString();
                        const fw2 = Number(fwRaw2.replace(/\D/g, "")) || (fwRaw2 === "bold" ? 700 : 400);
                        if (fw2 >= 600) return true;
                    }

                    return false;
                } catch {
                    return false;
                }
            };

            // ---------- Buttons ----------
            const buttonEls: any[] = Array.from(
                (doc?.querySelectorAll?.(
                    ["button", "input[type='button']", "input[type='submit']", "[role='button']"].join(",")
                ) as any) ?? []
            ) as any[];

            for (const el of buttonEls) {
                const selector = stableSelector(el);
                if (!selector || selector === "unknown" || seen.has(selector)) continue;

                const vis = isVisible(el);
                if (!vis) continue;

                seen.add(selector);

                const label = bestLabel(el);
                const dis = isDisabled(el);

                buttons.push({
                    type: "button",
                    text: label || undefined,
                    selector,
                    visible: vis,
                    enabled: vis && !dis.disabled,
                    disabledReason: dis.disabled ? dis.reason : undefined,
                });

                if (buttons.length >= 220) break;
            }

            // ---------- Toggles ----------
            const toggleEls: any[] = Array.from(
                (doc?.querySelectorAll?.(
                    ["input[type='checkbox']", "input[type='radio']", "[role='checkbox']", "[role='radio']"].join(",")
                ) as any) ?? []
            ) as any[];

            for (const el of toggleEls) {
                const selector = stableSelector(el);
                if (!selector || selector === "unknown" || seen.has(selector)) continue;

                const vis = isVisible(el);
                if (!vis) continue;

                seen.add(selector);

                const label = bestLabel(el);
                const dis = isDisabled(el);

                toggles.push({
                    type: "toggle",
                    text: label || undefined,
                    selector,
                    visible: vis,
                    enabled: vis && !dis.disabled,
                    disabledReason: dis.disabled ? dis.reason : undefined,
                });

                if (toggles.length >= 260) break;
            }

            // ---------- Links ----------
            const linkEls: any[] = Array.from((doc?.querySelectorAll?.("a[href], [role='link']") as any) ?? []) as any[];

            for (const el of linkEls) {
                const selector = stableSelector(el);
                if (!selector || selector === "unknown" || seen.has(selector)) continue;

                const vis = isVisible(el);
                if (!vis) continue;

                seen.add(selector);

                const label = bestLabel(el);
                const dis = isDisabled(el);
                const href = clean((el as any)?.href || attr(el, "href") || "");

                links.push({
                    type: "link",
                    text: label || undefined,
                    href: href || undefined,
                    selector,
                    visible: vis,
                    enabled: vis && !dis.disabled,
                    disabledReason: dis.disabled ? dis.reason : undefined,
                });

                if (links.length >= 220) break;
            }

            // ---------- Inputs ----------
            const inputEls: any[] = Array.from(
                (doc?.querySelectorAll?.(
                    ["input", "textarea", "select", "[role='searchbox']", "[role='combobox']", "[contenteditable='true']"].join(
                        ","
                    )
                ) as any) ?? []
            ) as any[];

            for (const el of inputEls) {
                const selector = stableSelector(el);
                if (!selector || selector === "unknown" || seen.has(selector)) continue;

                const vis = isVisible(el);
                if (!vis) continue;

                seen.add(selector);

                const placeholder = clean(
                    attr(el, "placeholder") || attr(el, "title") || attr(el, "aria-label") || attr(el, "name") || ""
                );

                inputs.push({
                    type: "input",
                    placeholder: placeholder ? take(placeholder, 80) : undefined,
                    selector,
                    visible: vis,
                });

                if (inputs.length >= 220) break;
            }

            // ---------- Alerts ----------
            const alertEls: any[] = Array.from(
                (doc?.querySelectorAll?.(
                    ["[role='alert']", "[aria-live]", "[data-testid*='toast']", "[data-testid*='snackbar']", ".toast", ".snackbar"].join(
                        ","
                    )
                ) as any) ?? []
            ) as any[];

            for (const el of alertEls) {
                const vis = isVisible(el);
                if (!vis) continue;

                const t = take(clean((el as any)?.innerText || (el as any)?.textContent || ""), 240);
                if (t && !alerts.includes(t)) alerts.push(t);

                if (alerts.length >= 14) break;
            }

            // ---------- NEW: Items (mail rows / list rows) ----------
            const itemSelectors = [
                "[role='row']",
                "[role='listitem']",
                "[role='option']",
                "[data-message-id]",
                "[data-thread-id]",
                "[data-uid]",
                "[data-id]",
                "[data-key]",
            ].join(",");

            const itemEls: any[] = Array.from((doc?.querySelectorAll?.(itemSelectors) as any) ?? []) as any[];

            let unreadCount = 0;

            for (const el of itemEls) {
                const vis = isVisible(el);
                if (!vis) continue;

                // avoid huge containers: keep only “row-like” items
                const label = bestLabel(el);
                if (!label) continue;
                if (label.length < 8) continue;
                if (label.length > 260) continue;

                const selector = stableSelector(el);
                if (!selector || selector === "unknown") continue;

                // separate namespace to not collide with buttons/links selectors
                const key = `item:${selector}`;
                if (seen.has(key)) continue;
                seen.add(key);

                const unread = looksUnread(el);
                if (unread) unreadCount += 1;

                items.push({
                    type: "item",
                    text: label,
                    selector,
                    visible: true,
                    meta: { unread },
                });

                if (items.length >= 40) break;
            }

            signals.itemsDetected = items.length;
            signals.unreadDetected = unreadCount;

            // ---------- Signals (food etc.) ----------
            const pageText = clean((doc as any)?.body?.innerText || (doc as any)?.body?.textContent || "");

            // minOrderRemaining
            const patterns: RegExp[] = [
                /ещ[её]\s+(\d[\d\s\u00A0]*)\s*₽\s+до\s+минимального\s+заказа/i,
                /не\s+хватает\s+(\d[\d\s\u00A0]*)\s*₽/i,
                /добав(ьте|ь)\s+(товар(ов)?|ещ[её]\s+товар(ов)?)\s+на\s+(\d[\d\s\u00A0]*)\s*₽/i,
                /добав(ьте|ь)\s+на\s+(\d[\d\s\u00A0]*)\s*₽/i,
                /минимальн(ая|ый)\s+(сумма\s+)?заказа[^0-9]{0,20}(\d[\d\s\u00A0]*)\s*₽/i,
            ];

            let foundRemain: number | undefined = undefined;

            for (const re of patterns) {
                const m = pageText.match(re);
                if (!m) continue;

                const allNums = m
                    .slice(1)
                    .map((x) => String(x ?? ""))
                    .map((x) => x.replace(/\D/g, ""))
                    .filter((x) => x.length > 0);

                if (!allNums.length) continue;

                const num = Number(allNums[allNums.length - 1]);
                if (!Number.isNaN(num) && num > 0) {
                    foundRemain = num;
                    break;
                }
            }

            if (foundRemain !== undefined) signals.minOrderRemaining = foundRemain;

            // requiredChoiceDetected
            const requiredLines: string[] = [];
            const reReq = /(выберите\s+блюдо\s+из\s+[^\n]+|выберите\s+[^\n]+|обязательн[оа]\s+[^\n]+)/gi;

            let mReq: RegExpExecArray | null;
            while ((mReq = reReq.exec(pageText)) !== null) {
                const line = clean(mReq[1] || "");
                if (line && !requiredLines.includes(line)) requiredLines.push(take(line, 120));
                if (requiredLines.length >= 6) break;
            }

            if (requiredLines.length) {
                signals.requiredChoiceDetected = true;
                signals.requiredChoiceGroups = requiredLines;
            }

            // combo detection
            const comboLines: string[] = [];
            const reCombo = /(комбо|набор|выгодно)[^\n]{0,80}/gi;

            let mCombo: RegExpExecArray | null;
            while ((mCombo = reCombo.exec(pageText)) !== null) {
                const line = clean(mCombo[0] || "");
                if (line && !comboLines.includes(line)) comboLines.push(take(line, 100));
                if (comboLines.length >= 8) break;
            }

            if (comboLines.length) {
                signals.comboDetected = true;
                signals.comboItems = comboLines;
            }

            // proceed buttons detection: STRICT (no "заказать/перейти")
            const proceedKw = ["оформ", "к оформлению", "перейти к оформлению", "оплат", "к оплате", "checkout", "payment", "pay", "place order", "confirm", "подтверд"];
            const proceedButtons: { text: string; selector: string; disabledReason?: string }[] = [];

            for (const b of buttons) {
                const t = clean(b.text || "").toLowerCase();
                if (!t) continue;
                if (!proceedKw.some((kw) => t.includes(kw))) continue;

                proceedButtons.push({ text: b.text || "", selector: b.selector, disabledReason: b.disabledReason });
                if (proceedButtons.length >= 6) break;
            }

            if (proceedButtons.length) {
                signals.proceedButtons = proceedButtons;
                signals.proceedDisabled = proceedButtons.some((pb) => {
                    const btn = buttons.find((x) => x.selector === pb.selector);
                    return btn?.enabled === false;
                });
            }

            return { buttons, toggles, inputs, links, items, alerts, signals };
        });
    }

    private generateStructureDescription(
        buttons: PageElement[],
        toggles: PageElement[],
        inputs: PageElement[],
        links: PageElement[],
        items: PageElement[],
        alerts: string[],
        signals: PageSignals,
        title: string
    ): string {
        const fmt = (e: PageElement) => {
            const label = e.text || e.placeholder || e.href || "без текста";
            const state =
                e.type === "input"
                    ? ""
                    : e.enabled === false
                        ? ` (disabled${e.disabledReason ? `: ${e.disabledReason}` : ""})`
                        : " (enabled)";
            const extra = e.type === "item" && e.meta?.unread !== undefined ? ` unread=${e.meta.unread}` : "";
            return ` • "${label}" → ${e.type}${state}${extra} селектор=${e.selector}`;
        };

        const sigParts: string[] = [];
        if (signals?.minOrderRemaining !== undefined) sigParts.push(`minOrderRemaining=${signals.minOrderRemaining}`);
        if (signals?.proceedDisabled !== undefined) sigParts.push(`proceedDisabled=${signals.proceedDisabled}`);
        if (signals?.requiredChoiceDetected) sigParts.push(`requiredChoiceDetected=true`);
        if (signals?.comboDetected) sigParts.push(`comboDetected=true`);
        if (signals?.itemsDetected !== undefined) sigParts.push(`itemsDetected=${signals.itemsDetected}`);
        if (signals?.unreadDetected !== undefined) sigParts.push(`unreadDetected=${signals.unreadDetected}`);

        const sig = sigParts.length ? sigParts.join(", ") : "none";

        return [
            `📄 Страница: ${title}`,
            ``,
            `📌 Signals: ${sig}`,
            signals?.proceedButtons?.length
                ? `📌 Proceed buttons: ${signals.proceedButtons.map((b) => `"${b.text}"`).join(" | ")}`
                : "",
            signals?.requiredChoiceGroups?.length ? `📌 Required: ${signals.requiredChoiceGroups.join(" | ")}` : "",
            signals?.comboItems?.length ? `📌 Combo: ${signals.comboItems.slice(0, 3).join("; ")}` : "",
            ``,
            alerts.length ? `🚨 Alerts (${alerts.length}):` : "",
            ...alerts.slice(0, 6).map((a) => ` • ${a}`),
            alerts.length ? `` : "",
            `🧷 Items (${items.length}):`,
            ...items.slice(0, 12).map(fmt),
            items.length > 12 ? ` ... и ещё ${items.length - 12}` : "",
            ``,
            `🧷 Toggles (${toggles.length}):`,
            ...toggles.slice(0, 16).map(fmt),
            toggles.length > 16 ? ` ... и ещё ${toggles.length - 16}` : "",
            ``,
            `🔘 Buttons (${buttons.length}):`,
            ...buttons.slice(0, 16).map(fmt),
            buttons.length > 16 ? ` ... и ещё ${buttons.length - 16}` : "",
            ``,
            `⌨️ Inputs (${inputs.length}):`,
            ...inputs.slice(0, 12).map(fmt),
            inputs.length > 12 ? ` ... и ещё ${inputs.length - 12}` : "",
            ``,
            `🔗 Links (${links.length}):`,
            ...links.slice(0, 12).map(fmt),
            links.length > 12 ? ` ... и ещё ${links.length - 12}` : "",
        ]
            .filter(Boolean)
            .join("\n");
    }

    private extractTitle(html: string): string {
        const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
        return (m?.[1] || "").trim();
    }

    private extractMainText(html: string): string {
        const text = String(html ?? "")
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();

        return text.slice(0, Number(process.env.MAX_PAGE_TEXT_CHARS ?? 5000));
    }
}

// For compatibility if somewhere a default import is used:
export default PageAnalyzer;