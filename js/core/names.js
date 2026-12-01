// Does the text name this contact, by its name or its company name?
export const namesContact = (text, c) => hasName(text, c.name) || hasName(text, c.company);

// Does `text` contain `name` as whole words? "Ana" must not match inside "Banana".
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function hasName(text, name) {
  const n = String(name || '').trim().toLowerCase();
  if (n.length < 3) return false;
  return new RegExp(`(^|[^a-z0-9])${esc(n).replace(/\s+/g, '\\s+')}([^a-z0-9]|$)`).test(String(text || '').toLowerCase());
}
