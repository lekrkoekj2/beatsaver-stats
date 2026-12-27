// Small SVG charts: bars or a line, with event markers, tooltips and keyboard control.
import { h } from "./dom.js";

const NS = "http://www.w3.org/2000/svg";
const s = (tag, attrs = {}, text) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
};

const tip = document.getElementById("tip");
export function hideTip() { tip.hidden = true; }
function showTip(content, x, y) {
  tip.replaceChildren(...content);
  tip.hidden = false;
  moveTip(x, y);
}
function moveTip(x, y) {
  const { width, height } = tip.getBoundingClientRect();
  const left = x + 14 + width > innerWidth - 8 ? x - width - 14 : x + 14;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.min(Math.max(8, y - height / 2), innerHeight - height - 8)}px`;
}

function ticks(min, max, count, integers) {
  const raw = (max - min) / count || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 5, 10].find((m) => m * mag >= raw) * mag;
  step = Math.max(integers ? 1 : 0.001, step); // no finer than the labels can show
  const out = [];
  for (let i = Math.floor(min / step); i <= Math.ceil(max / step); i++) out.push(+(i * step).toFixed(6));
  return out;
}

/**
 * points: [{ label, short, value (null = unknown), top (the part of a bar that's stacked on top), lines (replaces the value in the tooltip),
 *   partial, average, events: [{icon, title}], notes: [string], onClick }]
 * options: { kind: "bar" | "line", color: css var name, topColor, format, name, integers, averageName }
 */
export function chart(points, { kind, color, topColor, format, name, integers = true, averageName }) {
  const box = h("div", { class: "plot" });
  const values = points.flatMap((p) => [p.value, p.average]).filter((v) => v != null);
  if (!values.length) {
    box.append(h("p", { class: "empty" }, "Nothing to show for this period yet."));
    return box;
  }
  const height = 240, top = 26, bottom = 24;
  let selected = -1;

  function draw(width) {
    let lo = Math.min(...values), hi = Math.max(...values);
    if (kind === "bar") { lo = Math.min(0, lo); hi = Math.max(1, hi); }
    else if (lo === hi) { lo -= integers ? 1 : 0.01; hi += integers ? 1 : 0.01; }
    const ys = ticks(lo, hi, 4, integers);
    lo = ys[0]; hi = ys.at(-1);
    const left = Math.max(...ys.map((v) => format(v).length)) * 7 + 12;
    const band = (width - left - 8) / points.length;
    const x = (i) => left + band * (i + 0.5);
    const y = (v) => top + (height - top - bottom) * (1 - (v - lo) / (hi - lo));

    const svg = s("svg", {
      width, height, viewBox: `0 0 ${width} ${height}`, tabindex: 0, role: "img",
      "aria-label": `${name}. Use the arrow keys to step through the values${points[0].onClick ? ", Enter to open one" : ""}.`,
    });
    for (const v of ys) {
      svg.append(s("line", { x1: left, x2: width, y1: y(v), y2: y(v), class: v === 0 && kind === "bar" ? "axis" : "grid" }));
      svg.append(s("text", { x: left - 8, y: y(v) + 4, "text-anchor": "end" }, format(v)));
    }
    const every = Math.ceil(points.length / Math.max(2, Math.floor((width - left) / 84)));
    points.forEach((p, i) => {
      const px = x(i);
      if (i % every === 0 && px + 30 < width) svg.append(s("text", { x: Math.max(px, left + 16), y: height - 6, "text-anchor": "middle" }, p.short));
    });

    const hair = s("line", { y1: top - 4, y2: height - bottom, class: "hair", visibility: "hidden" });
    const marks = [];
    if (kind === "bar") {
      const w = Math.min(24, Math.max(1, band - (band > 4 ? 2 : band * 0.25)));
      points.forEach((p, i) => {
        if (!p.value) return;
        const x0 = x(i) - w / 2, up = p.value > 0 ? 1 : -1;
        const bar = (y0, y1) => {
          const len = Math.abs(y1 - y0), r = Math.min(4, w / 2, len);
          return s("path", { d: `M${x0} ${y0}V${y1 + r * up}Q${x0} ${y1} ${x0 + r} ${y1}H${x0 + w - r}Q${x0 + w} ${y1} ${x0 + w} ${y1 + r * up}V${y0}Z` });
        };
        marks[i] = s("g", { class: p.partial ? "bar partial" : "bar" });
        marks[i].style.fill = `var(${color})`;
        const below = p.value - (p.top ?? 0);
        if (p.top) {
          const upper = bar(below ? Math.max(y(p.value) + 1, y(below) - 1) : y(0), y(p.value)); // a small gap between the parts
          upper.style.fill = `var(${topColor})`;
          marks[i].append(upper);
          if (below) marks[i].append(s("rect", { x: x0, y: y(below) + 1, width: w, height: Math.max(1, y(0) - y(below) - 1) }));
        } else marks[i].append(bar(y(0), y(p.value)));
        svg.append(marks[i]);
      });
    }
    const path = (key) => {
      let d = "", pen = false;
      points.forEach((p, i) => {
        if (p[key] == null) { pen = false; return; }
        d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(p[key]).toFixed(1)}`;
        pen = true;
      });
      return d;
    };
    if (averageName) svg.append(s("path", { d: path("average"), class: "average" }));
    svg.append(hair);
    let dot;
    if (kind === "line") {
      const line = s("path", { d: path("value"), class: "line" });
      line.style.stroke = `var(${color})`;
      dot = s("circle", { r: 5, class: "dot" });
      dot.style.fill = `var(${color})`;
      svg.append(line, dot);
    }
    const restDot = () => {
      if (!dot) return;
      const last = points.findLastIndex((p) => p.value != null);
      dot.setAttribute("cx", x(last)); dot.setAttribute("cy", y(points[last].value));
    };
    restDot();
    points.forEach((p, i) => {
      if (!p.events?.length) return;
      const mark = p.events[0].icon();
      const size = band >= 9 ? 13 : 8; // icons when there's room, dots of the same color when there isn't
      if (size === 8) svg.append(s("circle", { cx: x(i), cy: top - 11, r: 3, class: mark.getAttribute("class") }));
      else {
        for (const [k, v] of Object.entries({ x: x(i) - size / 2, y: top - 19, width: size, height: size })) mark.setAttribute(k, v);
        svg.append(mark);
      }
    });

    const select = (i, cx, cy) => {
      if (i >= 0 && i === selected && cx != null) return moveTip(cx, cy);
      if (selected >= 0) marks[selected]?.classList.remove("on");
      selected = i;
      if (i < 0) { hair.setAttribute("visibility", "hidden"); restDot(); hideTip(); return; }
      const p = points[i];
      marks[i]?.classList.add("on");
      hair.setAttribute("x1", x(i)); hair.setAttribute("x2", x(i)); hair.setAttribute("visibility", "visible");
      if (dot && p.value != null) { dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(p.value)); }
      const rect = svg.getBoundingClientRect();
      const maps = p.maps?.();
      showTip([
        h("div", { class: "tip-date" }, p.label),
        ...(p.lines ?? [h("div", {}, h("strong", {}, p.value == null ? "–" : format(p.value)), ` ${name.toLowerCase()}`)]),
        p.average != null && h("div", { class: "dim" }, `${format(p.average)} ${averageName}`),
        ...(p.notes ?? []).map((n) => h("div", { class: "dim" }, n)),
        maps?.length > 0 && h("div", { class: "tip-maps" }, maps),
        ...(p.events ?? []).slice(0, 6).map((e) => h("div", { class: "tip-event" }, e.icon(), h("span", {}, e.text()))),
        p.events?.length > 6 && h("div", { class: "dim" }, `and ${p.events.length - 6} more`),
      ].filter(Boolean), cx ?? rect.left + x(i), cy ?? rect.top + height / 2);
    };
    const at = (e) => {
      const i = Math.floor((e.clientX - svg.getBoundingClientRect().left - left) / band);
      return Math.min(points.length - 1, Math.max(0, i));
    };
    svg.addEventListener("pointermove", (e) => select(at(e), e.clientX, e.clientY));
    svg.addEventListener("pointerleave", () => select(-1));
    svg.addEventListener("blur", () => select(-1));
    svg.addEventListener("click", (e) => { const go = points[at(e)].onClick; if (go) { hideTip(); go(); } });
    svg.addEventListener("keydown", (e) => {
      const from = selected < 0 ? points.length : selected;
      if (e.key === "ArrowLeft") select(Math.max(0, from - 1));
      else if (e.key === "ArrowRight") select(Math.min(points.length - 1, from + 1));
      else if (e.key === "Enter" && selected >= 0 && points[selected].onClick) { hideTip(); points[selected].onClick(); }
      else return;
      e.preventDefault();
    });
    if (points[0].onClick) svg.classList.add("clickable");
    box.replaceChildren(svg);
  }

  let drawn = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.floor(entry.contentRect.width);
    if (width > 0 && width !== drawn) draw(drawn = width);
  }).observe(box);
  return box;
}
