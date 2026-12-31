/* Draft Guard 0.9.0 - auto-save and recover unsaved Oracle APEX forms (APEX 24.1+) */
window.draftGuard = (function (apex, $) {
    "use strict";

    const TEXT = {
        "DRAFT_GUARD.FOUND": "You have an unsaved draft of this form from %0.",
        "DRAFT_GUARD.CONFLICT": "%0 field(s) in this record have changed since the draft was made. Restoring will replace them with your draft values.",
        "DRAFT_GUARD.PAUSED": "Auto-save is paused until you choose.",
        "DRAFT_GUARD.RESTORE": "Restore draft",
        "DRAFT_GUARD.DISCARD": "Discard draft",
        "DRAFT_GUARD.RESTORED": "Draft restored. Check it, then save.",
        "DRAFT_GUARD.PARTIAL": "Draft restored, but these fields could not be filled: %0",
        "DRAFT_GUARD.SAVED": "Draft saved %0",
        "DRAFT_GUARD.FAILED": "Draft not saved. Save your work soon."
    };

    let cfg = null, baseline = {}, dirty = false, busy = false;
    let paused = true, submitting = false, hasDraft = false, status$ = null;

    function msg(key, arg) {
        const text = apex.lang.hasMessage && apex.lang.hasMessage(key) ? apex.lang.getMessage(key) : TEXT[key];
        return text.replace("%0", () => arg === undefined ? "" : arg);
    }

    const list = s => (s || "").split(",").map(x => x.trim().toUpperCase()).filter(Boolean);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    // Hidden items are skipped because restoring a protected one would make the submit fail.
    function trackable(id) {
        const el = document.getElementById(id);
        if (!el || cfg.keys.includes(id) || cfg.excluded.includes(id)) { return false; }
        if (["hidden", "password", "file"].includes(el.type)) { return false; }
        if (el.classList.contains("display_only") || el.classList.contains("apex-item-display-only")) { return false; }
        return !el.querySelector("input[type=file],input[type=password]");
    }

    const itemIds = () => Object.keys(apex.items).filter(trackable);
    const recordKey = () => cfg.keys.map(k => apex.item(k).getValue()).join(":");

    function displayValue(id, value) {
        const el = document.getElementById(id), item = apex.item(id);
        if (el.tagName === "INPUT" && el.classList.contains("apex-item-popup-lov") && !Array.isArray(value)) {
            return el.value;
        }
        if (typeof item.displayValueFor !== "function") { return undefined; }
        return Array.isArray(value) ? value.map(v => item.displayValueFor(v)) : item.displayValueFor(value);
    }

    // v = typed value, d = display value, o = value when the page was opened
    function changes() {
        const out = {};
        itemIds().forEach(id => {
            const v = apex.item(id).getValue();
            if (id in baseline && !same(v, baseline[id])) {
                out[id] = { v: v, d: displayValue(id, v), o: baseline[id] };
            }
        });
        return out;
    }

    function call(action, data) {
        const payload = { x01: action, x02: recordKey() };
        if (data) { payload.p_clob_01 = data; }
        return new Promise((resolve, reject) => {
            apex.server.plugin(cfg.ajaxId, payload, {
                dataType: "json",
                success: r => r && r.ok ? resolve(r) : reject(r),
                error: (xhr, state, err) => reject(err || state)
            });
        });
    }

    function showStatus(text, failed) {
        if (!cfg.showStatus && !failed) { return; }
        if (!status$) {
            status$ = $("<div class='draftguard-status' role='status' aria-live='polite'></div>").appendTo(document.body);
        }
        status$.text(text).toggleClass("is-failed", !!failed);
    }

    async function save() {
        if (!cfg || paused || submitting || busy || !dirty) { return; }
        const data = changes(), any = Object.keys(data).length > 0;
        if (!any && !hasDraft) { dirty = false; return; }
        busy = true;
        dirty = false;
        try {
            await call(any ? "SAVE" : "DISCARD", any ? JSON.stringify({ items: data }) : null);
            hasDraft = any;
            showStatus(any ? msg("DRAFT_GUARD.SAVED", new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })) : "");
        } catch (e) {
            dirty = true;       // try again at the next interval
            apex.debug.warn("Draft Guard: save failed", e);
            showStatus(msg("DRAFT_GUARD.FAILED"), true);
        } finally {
            busy = false;
        }
    }

    const wait = ms => new Promise(r => setTimeout(r, ms));

    async function settled() {
        await wait(150);
        for (let i = 0; i < 50 && $.active > 0; i++) { await wait(100); }
    }

    // Cascading lists reload and clear themselves when their parent changes,
    // so values are checked and set again until they stay.
    async function apply(items) {
        const ids = Object.keys(items).filter(trackable);
        const wrong = () => ids.filter(id => !same(apex.item(id).getValue(), items[id].v));
        for (let pass = 0; pass < 5 && wrong().length; pass++) {
            wrong().forEach(id => apex.item(id).setValue(items[id].v, items[id].d));
            await settled();
        }
        return Object.keys(items).filter(id => !ids.includes(id)).concat(wrong());
    }

    function label(id) {
        return $("label[for='" + id + "'], #" + id + "_LABEL").first().text().trim() || id;
    }

    function prompt(savedAt, items) {
        const conflicts = Object.keys(items).filter(id =>
            trackable(id) && !same(baseline[id], items[id].o) && !same(baseline[id], items[id].v)).length;
        const box$ = $("<div class='draftguard-prompt' role='region' aria-live='polite'></div>");
        const text$ = $("<div class='draftguard-text'></div>").appendTo(box$);
        $("<strong></strong>").text(msg("DRAFT_GUARD.FOUND", new Date(savedAt).toLocaleString())).appendTo(text$);
        if (conflicts) { $("<div></div>").text(msg("DRAFT_GUARD.CONFLICT", String(conflicts))).appendTo(text$); }
        $("<div></div>").text(msg("DRAFT_GUARD.PAUSED")).appendTo(text$);

        const button = (key, hot) => $("<button type='button' class='t-Button'></button>")
            .toggleClass("t-Button--hot", hot).text(msg(key)).appendTo(box$);
        const restore$ = button("DRAFT_GUARD.RESTORE", true);
        const discard$ = button("DRAFT_GUARD.DISCARD", false);
        const lock = on => box$.find("button").prop("disabled", on);

        restore$.on("click", async () => {
            lock(true);
            const failed = await apply(items);
            box$.remove();
            hasDraft = true;
            if (failed.length) {
                // Keep the stored draft complete until the user edits the form again
                dirty = false;
                apex.message.alert(msg("DRAFT_GUARD.PARTIAL", failed.map(label).join(", ")));
            } else {
                showStatus(msg("DRAFT_GUARD.RESTORED"));
            }
            paused = false;
        });

        discard$.on("click", async () => {
            lock(true);
            try {
                await call("DISCARD");
                box$.remove();
                paused = false;
            } catch (e) {
                apex.debug.warn("Draft Guard: discard failed", e);
                lock(false);
            }
        });

        const host$ = $(".t-Dialog-body, .t-Body-contentInner").first();
        (host$.length ? host$ : $("#wwvFlowForm, body").first()).prepend(box$);
    }

    async function init(action) {
        if (cfg) { return; }    // one instance per page
        cfg = {
            ajaxId: action.ajaxIdentifier,
            interval: Math.max(3, Number(action.attribute01) || 10) * 1000,
            keys: list(action.attribute02),
            excluded: list(action.attribute03),
            showStatus: action.attribute05 !== "N"
        };

        // Rich text editors and similar items load late
        await Promise.all(itemIds().map(id => {
            const item = apex.item(id);
            return typeof item.whenReady === "function" ? item.whenReady() : null;
        }));
        itemIds().forEach(id => { baseline[id] = apex.item(id).getValue(); });

        $(document).on("input.draftguard change.draftguard", () => { dirty = true; submitting = false; });
        // Stop saving during a submit so that a draft is not written again after the page process cleared it
        $(apex.gPageContext$ || document).on("apexbeforepagesubmit.draftguard", () => { submitting = true; });
        document.addEventListener("visibilitychange", () => { if (document.hidden) { save(); } });
        setInterval(save, cfg.interval);

        try {
            const found = await call("CHECK");
            const items = found.data ? JSON.parse(found.data).items : null;
            if (items && Object.keys(items).length) {
                prompt(found.savedAt, items);
                return;         // stays paused until the user chooses
            }
        } catch (e) {
            // An older draft may exist, so do not risk overwriting it
            apex.debug.warn("Draft Guard: check failed", e);
            showStatus(msg("DRAFT_GUARD.FAILED"), true);
            return;
        }
        paused = false;
    }

    // For a Cancel button that should also throw the draft away
    async function discard() {
        paused = true;
        await call("DISCARD");
        hasDraft = false;
        dirty = false;
    }

    return { init: init, save: save, discard: discard };
})(window.apex, window.apex.jQuery);
