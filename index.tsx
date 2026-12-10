/*
 * FocusMode, a Vencord plugin
 * Copyright (c) 2026 lucas.vmm
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption } from "@api/Commands";
import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { getUserSettingLazy } from "@api/UserSettings";
import { classNameFactory } from "@utils/css";
import definePlugin, { OptionType } from "@utils/types";
import { createRoot, useEffect, useState } from "@webpack/common";
import type { Root } from "react-dom/client";

export const AUTHOR = { name: "lucas.vmm", id: 418195992605884427n };

const cl = classNameFactory("vc-fm-");
const KEY = "FocusMode_v1";
const StatusSetting = getUserSettingLazy<string>("status", "status")!;

interface Session {
    phase: "focus" | "break";
    endsAt: number;
    startedAt: number;
    previousStatus?: string;
    round: number;
}

interface Stats {
    sessions: number;
    minutes: number;
    days: Record<string, number>;
}

let session: Session | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

const today = () => new Date().toISOString().slice(0, 10);
const fmt = (ms: number) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

async function addStats(minutes: number) {
    const stats = (await DataStore.get<Stats>(KEY)) ?? { sessions: 0, minutes: 0, days: {} };
    stats.sessions++;
    stats.minutes += minutes;
    stats.days[today()] = (stats.days[today()] ?? 0) + minutes;
    await DataStore.set(KEY, stats);
}

async function setStatus(status: string | undefined) {
    if (status && StatusSetting.getSetting() !== status) await StatusSetting.updateSetting(status);
}

async function startFocus(minutes: number, round = 1) {
    const previous = session?.previousStatus ?? StatusSetting.getSetting();
    session = { phase: "focus", startedAt: Date.now(), endsAt: Date.now() + minutes * 60_000, previousStatus: previous, round };
    if (settings.store.setDnd) await setStatus("dnd");
    render();
}

export async function stopFocus(notify = false) {
    if (!session) return;
    const s = session;
    session = null;
    if (settings.store.setDnd) await setStatus(s.previousStatus);
    render();
    if (notify) void showNotification({ title: "Focus stopped", body: `You focused for ${Math.round((Date.now() - s.startedAt) / 60_000)} minutes.` });
}

async function tick() {
    if (!session || Date.now() < session.endsAt) return;
    const s = session;

    if (s.phase === "focus") {
        const mins = Math.round((s.endsAt - s.startedAt) / 60_000);
        void addStats(mins);
        if (settings.store.breakMinutes > 0) {
            session = { ...s, phase: "break", startedAt: Date.now(), endsAt: Date.now() + settings.store.breakMinutes * 60_000 };
            if (settings.store.setDnd) await setStatus(s.previousStatus);
            void showNotification({ title: "🎉 Focus done!", body: `${mins} minutes of focus. Take a ${settings.store.breakMinutes}-minute break.` });
            render();
        } else {
            await stopFocus();
            void showNotification({ title: "🎉 Focus done!", body: `${mins} minutes of focus. Nice work!` });
        }
        return;
    }

    if (settings.store.autoRepeat) {
        void showNotification({ title: "Break over", body: "Starting the next focus round." });
        await startFocus(settings.store.focusMinutes, s.round + 1);
    } else {
        session = { ...s, phase: "focus" };
        await stopFocus();
        void showNotification({ title: "Break over", body: "Type /focus to start another round." });
    }
}

function Widget() {
    const [, force] = useState(0);
    useEffect(() => {
        const t = setInterval(() => force(x => x + 1), 1000);
        return () => clearInterval(t);
    }, []);
    if (!session) return null;
    const left = session.endsAt - Date.now();
    const total = session.endsAt - session.startedAt;
    const pct = Math.min(100, 100 - (left / total) * 100);

    return (
        <div className={cl("widget", session.phase)}>
            <div className={cl("bar")} style={{ width: `${pct}%` }} />
            <span className={cl("label")}>{session.phase === "focus" ? `🎯 Focus #${session.round}` : "☕ Break"}</span>
            <span className={cl("time")}>{fmt(left)}</span>
            <button className={cl("stop")} title="Stop" onClick={() => void stopFocus(true)}>✕</button>
        </div>
    );
}

function render() {
    if (!container) {
        container = document.createElement("div");
        container.id = "vc-fm-root";
        document.body.append(container);
        root = createRoot(container);
    }
    root!.render(<Widget />);
}

async function statsText() {
    const stats = (await DataStore.get<Stats>(KEY)) ?? { sessions: 0, minutes: 0, days: {} };
    const week = Object.entries(stats.days)
        .filter(([d]) => Date.now() - new Date(d).getTime() < 7 * 86_400_000)
        .reduce((a, [, m]) => a + m, 0);
    return `Today: ${stats.days[today()] ?? 0} min · Last 7 days: ${week} min · All time: ${stats.minutes} min in ${stats.sessions} sessions`;
}

const settings = definePluginSettings({
    focusMinutes: { type: OptionType.NUMBER, description: "Default focus length (minutes)", default: 25 },
    breakMinutes: { type: OptionType.NUMBER, description: "Break after each focus round (0 = no break)", default: 5 },
    autoRepeat: { type: OptionType.BOOLEAN, description: "Start the next focus round automatically after the break", default: false },
    setDnd: { type: OptionType.BOOLEAN, description: "Switch to Do Not Disturb while focusing (your old status comes back after)", default: true }
});

export default definePlugin({
    name: "FocusMode",
    description: "Pomodoro-style focus timer: /focus turns on Do Not Disturb, shows a small countdown, reminds you to take breaks and keeps your focus stats.",
    tags: ["Utility"],
    authors: [AUTHOR],
    searchTerms: ["focus", "pomodoro", "timer", "dnd", "productivity"],
    settings,

    commands: [
        {
            name: "focus",
            description: "Start a focus timer (or stop the current one)",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [{ name: "minutes", description: "How long (default from settings)", type: ApplicationCommandOptionType.INTEGER, required: false }],
            execute(args) {
                if (session) return void stopFocus(true);
                const minutes = Number(findOption(args, "minutes", settings.store.focusMinutes)) || 25;
                void startFocus(Math.min(600, Math.max(1, minutes)));
            }
        },
        {
            name: "focusstats",
            description: "See how much you've focused",
            inputType: ApplicationCommandInputType.BUILT_IN,
            async execute() {
                void showNotification({ title: "🎯 Focus stats", body: await statsText() });
            }
        }
    ],

    start() {
        timer = setInterval(() => void tick(), 1000);
    },

    stop() {
        clearInterval(timer);
        void stopFocus();
        root?.unmount();
        container?.remove();
        root = container = undefined;
    }
});
