// Everything around the pages: the sidebar (a slide-in menu on phones) and the glow behind the top of the screen.
import { PROFILE } from "./config.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";

const root = document.documentElement;
const sidebar = document.getElementById("sidebar");
const topbar = document.getElementById("topbar");
const COLLAPSED_KEY = "sidebar-collapsed";

const NAV = [
  ["", "Overview", "chart-line"],
  ["day", "Day by day", "calendar-day"],
  ["maps", "Maps", "map"],
  ["packs", "Packs", "compact-disc"],
  ["events", "Events", "flag"],
];


const logo = () => h("a", { class: "logo", href: "#/", "aria-label": "BeatSaver stats, overview" },
  h("img", { src: "icon.svg", alt: "" }), h("span", {}, h("b", {}, "BEAT"), "STATS"));

const avatar = () => h("img", { class: "avatar", src: `https://cdn.beatsaver.com/avatar/${PROFILE.id}.jpg`, alt: "" });
const profileUrl = `https://beatsaver.com/profile/${PROFILE.id}`;

const liveText = h("span", {});
const live = h("div", { class: "item live-state", hidden: true }, h("span", { class: "ico" }, h("i", {})), liveText);
export function setLive(on, title) {
  live.hidden = false;
  live.classList.toggle("off", !on);
  liveText.textContent = on ? "Live votes" : "Votes aren't live";
  live.title = title;
}

const lockLabel = h("span", {});
const lockIcon = h("span", { class: "ico" });
const lock = h("button", { class: "item", type: "button" }, lockIcon, lockLabel);
const collapse = h("button", { class: "item collapse", type: "button", onclick: () => setCollapsed(!root.classList.contains("collapsed")) },
  h("span", { class: "ico" }, icon("angle-double-left")), h("span", {}, "Collapse"));

function setCollapsed(on) {
  root.classList.toggle("collapsed", on);
  localStorage.setItem(COLLAPSED_KEY, on ? "1" : "0");
  collapse.title = on ? "Expand sidebar" : "";
  collapse.setAttribute("aria-label", on ? "Expand sidebar" : "Collapse sidebar");
}

const openButton = h("button", { class: "icon-btn", type: "button", "aria-label": "Menu", "aria-expanded": "false", onclick: () => setDrawer(true) }, icon("bars"));
const closeButton = h("button", { class: "icon-btn drawer-close", type: "button", "aria-label": "Close menu", onclick: () => setDrawer(false) }, icon("times"));
function setDrawer(open) {
  if (root.classList.contains("drawer") === open) return;
  root.classList.toggle("drawer", open);
  openButton.setAttribute("aria-expanded", String(open));
  (open ? closeButton : openButton).focus({ preventScroll: true });
}

export function buildShell(onLock) {
  lock.addEventListener("click", () => { setDrawer(false); onLock(); });
  sidebar.append(
    h("div", { class: "side-top" }, logo(), closeButton),
    h("nav", {}, NAV.map(([page, label, name]) =>
      h("a", { class: "item", href: `#/${page}`, "data-page": page, title: label }, h("span", { class: "ico" }, icon(name)), h("span", {}, label)))),
    h("div", { class: "grow" }),
    live, lock, collapse,
    h("a", { class: "profile", href: profileUrl, target: "_blank", rel: "noopener", title: "BeatSaver profile (opens in a new tab)" },
      avatar(), h("span", { class: "profile-text" }, h("span", { class: "name" }, PROFILE.name),
        h("span", { class: "profile-link" }, "BeatSaver profile", icon("external-link-alt")))),
  );
  topbar.append(logo(), h("a", { class: "icon-btn", href: profileUrl, target: "_blank", rel: "noopener", "aria-label": "Your BeatSaver profile" }, avatar()), openButton);
  sidebar.addEventListener("click", (e) => { if (e.target.closest("a")) setDrawer(false); });
  document.getElementById("backdrop").addEventListener("click", () => setDrawer(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") setDrawer(false); });
  setCollapsed(localStorage.getItem(COLLAPSED_KEY) === "1");
  setLocked(true);
}

export function setLocked(locked) {
  lockLabel.textContent = locked ? "Unlock editing" : "Lock editing";
  lock.title = lockLabel.textContent;
  lockIcon.replaceChildren(icon(locked ? "lock" : "lock-open"));
}

export function updateShell(page) {
  setDrawer(false);
  for (const a of sidebar.querySelectorAll("[data-page]")) {
    if (a.dataset.page === page) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
}

// ---- Glow: blurred covers that slowly fade into each other ----
const glow = document.getElementById("glow");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let covers = [], at = 0, timer;
function showCover() {
  const old = [...glow.children];
  const layer = h("div", { class: "glow-layer" });
  const image = new Image();
  image.onload = () => {
    if (image.dataset.for !== covers.join()) return; // another page was opened in the meantime
    layer.style.backgroundImage = `url("${image.src}")`;
    glow.append(layer);
    layer.getBoundingClientRect(); // so the fade starts from invisible
    layer.classList.add("on");
    for (const l of old) { l.classList.remove("on"); setTimeout(() => l.remove(), 4200); }
  };
  image.dataset.for = covers.join();
  image.src = covers[at % covers.length];
}
export function setGlow(urls) {
  urls = urls.filter(Boolean);
  if (urls.join() === covers.join()) return;
  covers = urls;
  at = 0;
  clearInterval(timer);
  if (!covers.length) return glow.replaceChildren();
  showCover();
  if (covers.length > 1 && !calm.matches) timer = setInterval(() => { if (!document.hidden) { at++; showCover(); } }, 15000);
}
