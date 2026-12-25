// Creates an element. Text is always inserted as text, never as HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  el.append(...children.flat().filter((c) => c != null && c !== false));
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "value") el.value = value; // after the children, so it works for <select>
    else el.setAttribute(key, value === true ? "" : value);
  }
  return el;
}
