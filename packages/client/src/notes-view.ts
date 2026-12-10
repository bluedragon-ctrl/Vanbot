/**
 * The painter's notes as a timeline of steps (display only; see plan-format.ts).
 * Each step shows a one-line headline; opened, it shows what the step paints
 * ("Now") as a list, with the review and the plan for later steps behind a click.
 */
import { headline, parsePlan, splitLeadIn, splitTech, type PlanSection, type SectionKind } from "./plan-format.js";

export type StepState = "done" | "planning" | "painting";

export interface TimelineEntry {
  /** Stable id within its instruction, for remembering open/closed state. */
  key: string;
  /** "Study", "Step 2", ... */
  label: string;
  /** The plan text; missing while it is being written. */
  text?: string;
  /** A master's remark in its own voice, shown under the headline. */
  remark?: string;
  /** Section kind for plan text without labels. */
  fallback: SectionKind;
  state: StepState;
  /** Shown first in the opened step (the draft canvas). */
  extra?: HTMLElement;
  /** Open unless the person toggled it. */
  open: boolean;
}

const HIDE_TECH_KEY = "vanbot.notes.hideTech";
const HIDE_TECH_CLASS = "notes-hide-tech";

/** Applies the saved "hide numbers" choice; call once at startup. */
export function initNotesView() {
  document.body.classList.toggle(HIDE_TECH_CLASS, localStorage.getItem(HIDE_TECH_KEY) === "1");
}

/** A small button for a notes header that hides or shows coordinates and brush parameters. */
export function techToggle(): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tech-toggle";
  const sync = () => {
    const hidden = document.body.classList.contains(HIDE_TECH_CLASS);
    button.textContent = hidden ? "Show numbers" : "Hide numbers";
    button.title = hidden ? "Show coordinates, sizes and brush settings" : "Hide coordinates, sizes and brush settings";
  };
  button.addEventListener("click", (e) => {
    // Inside a <summary>: do not open or close the notes.
    e.preventDefault();
    e.stopPropagation();
    const hidden = document.body.classList.toggle(HIDE_TECH_CLASS);
    localStorage.setItem(HIDE_TECH_KEY, hidden ? "1" : "0");
    document.querySelectorAll<HTMLButtonElement>("button.tech-toggle").forEach((b) => b.dispatchEvent(new Event("sync")));
  });
  button.addEventListener("sync", sync);
  sync();
  return button;
}

/**
 * Opens `details` as the person last left it, else as `byDefault`, and
 * remembers their changes in `state`. Setting `open` also fires "toggle", so
 * that first event, which matches the default, is not taken for a choice.
 */
export function rememberOpen<K>(details: HTMLDetailsElement, state: Map<K, boolean> | WeakMap<K & object, boolean>, key: K, byDefault: boolean) {
  const map = state as Map<K, boolean>;
  const initial = map.get(key) ?? byDefault;
  details.open = initial;
  details.addEventListener("toggle", () => {
    if (details.open === initial && !map.has(key)) return;
    map.set(key, details.open);
  });
}

/**
 * The steps of one instruction as a vertical timeline. `openState` keeps the
 * open/closed choices the person made, across re-renders.
 */
export function renderTimeline(entries: TimelineEntry[], openState: Map<string, boolean>): HTMLElement {
  const list = document.createElement("ol");
  list.className = "timeline";
  for (const entry of entries) list.append(renderStep(entry, openState));
  return list;
}

/** A master's remark (MASTER_VOICE=remark): a short quote in its own voice. */
export function renderRemark(text: string, tag: "p" | "span" = "p"): HTMLElement {
  const el = document.createElement(tag);
  el.className = "remark";
  el.textContent = `“${text.replace(/^["“]+|["”]+$/g, "")}”`;
  return el;
}

/** The plan of a single step, without the timeline around it. */
export function renderPlanBody(text: string, fallback: SectionKind, openState: Map<string, boolean>, key: string): HTMLElement {
  const body = document.createElement("div");
  body.className = "plan";
  const sections = parsePlan(text, fallback);
  const main = sections.find((s) => s.kind === "now");
  if (!main) {
    for (const s of sections) body.append(renderSection(s, sections.length > 1));
    return body;
  }
  body.append(renderSection(main, true));
  for (const s of sections) {
    if (s === main) continue;
    const more = document.createElement("details");
    more.className = `more more-${s.kind}`;
    const id = `${key}:${s.kind}`;
    rememberOpen(more, openState, id, false);
    const summary = document.createElement("summary");
    summary.textContent = s.items.length > 1 ? `${s.label} · ${s.items.length} points` : s.label;
    more.append(summary, renderItems(s.items));
    body.append(more);
  }
  return body;
}

function renderStep(entry: TimelineEntry, openState: Map<string, boolean>): HTMLElement {
  const li = document.createElement("li");
  li.className = `tl-step tl-${entry.state}`;
  const details = document.createElement("details");
  rememberOpen(details, openState, entry.key, entry.open);
  const summary = document.createElement("summary");
  const dot = document.createElement("span");
  dot.className = "tl-dot";
  dot.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "tl-label";
  label.textContent = entry.label;
  const title = document.createElement("span");
  title.className = "tl-title";
  const sections: PlanSection[] = entry.text ? parsePlan(entry.text, entry.fallback) : [];
  const status = entry.state === "planning" ? "planning…" : entry.state === "painting" ? "painting…" : "";
  title.textContent = [headline(sections), status].filter(Boolean).join(" · ");
  summary.append(dot, label, title);
  if (entry.remark) summary.append(renderRemark(entry.remark, "span"));
  details.append(summary);
  if (entry.extra) details.append(entry.extra);
  if (entry.text) details.append(renderPlanBody(entry.text, entry.fallback, openState, entry.key));
  li.append(details);
  return li;
}

function renderSection(section: PlanSection, withLabel: boolean): HTMLElement {
  const div = document.createElement("div");
  div.className = `section section-${section.kind}`;
  if (withLabel) {
    const label = document.createElement("span");
    label.className = "section-label";
    label.textContent = section.label;
    div.append(label);
  }
  div.append(renderItems(section.items));
  return div;
}

function renderItems(items: string[]): HTMLElement {
  if (items.length === 1) {
    const p = document.createElement("p");
    appendItem(p, items[0]);
    return p;
  }
  const ul = document.createElement("ul");
  for (const item of items) {
    const li = document.createElement("li");
    appendItem(li, item);
    ul.append(li);
  }
  return ul;
}

function appendItem(el: HTMLElement, item: string) {
  const lead = splitLeadIn(item);
  if (lead) {
    const strong = document.createElement("strong");
    strong.textContent = `${lead[0]}: `;
    el.append(strong);
  }
  for (const seg of splitTech(lead ? lead[1] : item)) {
    if (!seg.tech) {
      el.append(seg.text);
      continue;
    }
    const span = document.createElement("span");
    span.className = "tech";
    span.textContent = seg.text;
    el.append(span);
  }
}
