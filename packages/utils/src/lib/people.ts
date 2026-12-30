/** How a person is named in staff screens and exports. A keycloak id alone says nothing. */
export function personLabel({ fullName, email, userId }: { fullName?: string; email?: string; userId: string }) {
  const name = fullName?.trim();
  return name ? `${name} (${email || userId})` : email || userId;
}

/** One CSV line. Names are typed by users, so a cell a spreadsheet would run as a formula is defused. */
export function toCsvLine(cells: (string | number)[]) {
  return cells
    .map((cell) => {
      let text = String(cell);
      if (/^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text))) text = `'${text}`;
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    })
    .join(',');
}
