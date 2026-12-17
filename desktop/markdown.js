'use strict';
// This renderer never interprets raw HTML or turns text into navigable links.
window.renderMarkdown = function renderMarkdown(container, input) {
  if(input.length>200000){container.textContent=input;return;}
  const text = String(input ?? '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const doc = container.ownerDocument;
  container.replaceChildren();
  container.classList.add('markdown');

  function inline(parent, value) {
    let i = 0, plain = '';
    function flush() { if (plain) { parent.append(doc.createTextNode(plain)); plain = ''; } }
    while (i < value.length) {
      const marker = value.startsWith('**', i) ? '**' : value[i] === '`' ? '`' : '';
      if (marker) {
        const end = value.indexOf(marker, i + marker.length);
        if (end > i + marker.length) {
          flush();
          const node = doc.createElement(marker === '**' ? 'strong' : 'code');
          node.textContent = value.slice(i + marker.length, end);
          parent.append(node); i = end + marker.length; continue;
        }
      }
      plain += value[i++];
    }
    flush();
  }
  function cellValues(line) {
    const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return trimmed.split('|').map(x => x.trim()).slice(0, 30);
  }
  function tableRule(line) {
    const cells = cellValues(line);
    return cells.length > 1 && cells.every(x => /^:?-{3,}:?$/.test(x));
  }
  function special(line) {
    return /^\s*```/.test(line) || /^#{1,6}\s+/.test(line) || /^\s*>\s?/.test(line) || /^\s*(?:[-*+]\s+|\d{1,6}\.\s+)/.test(line);
  }
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s*```/.test(line)) {
      i++; const content = [];
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) content.push(lines[i++]);
      if (i < lines.length) i++;
      const pre = doc.createElement('pre'), code = doc.createElement('code');
      code.textContent = content.join('\n'); pre.append(code); container.append(pre); continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) { const node = doc.createElement('h' + heading[1].length); inline(node, heading[2]); container.append(node); i++; continue; }
    if (i + 1 < lines.length && line.includes('|') && tableRule(lines[i + 1])) {
      const table = doc.createElement('table'), head = doc.createElement('thead'), row = doc.createElement('tr');
      const headers = cellValues(line); for (const value of headers) { const th = doc.createElement('th'); th.scope = 'col'; inline(th, value); row.append(th); }
      head.append(row); table.append(head); i += 2; const body = doc.createElement('tbody');
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const tr = doc.createElement('tr'), cells = cellValues(lines[i++]);
        for (let j = 0; j < headers.length; j++) { const td = doc.createElement('td'); inline(td, cells[j] || ''); tr.append(td); }
        body.append(tr);
      }
      table.append(body); container.append(table); continue;
    }
    const item = /^\s*([-*+]\s+|\d{1,6}\.\s+)(.*)$/.exec(line);
    if (item) {
      const ordered = /^\d/.test(item[1]), list = doc.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const current = /^\s*([-*+]\s+|\d{1,6}\.\s+)(.*)$/.exec(lines[i]);
        if (!current || /^\d/.test(current[1]) !== ordered) break;
        const li = doc.createElement('li'); inline(li, current[2]); list.append(li); i++;
      }
      container.append(list); continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const block = doc.createElement('blockquote'), parts = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) parts.push(lines[i++].replace(/^\s*>\s?/, ''));
      inline(block, parts.join('\n')); container.append(block); continue;
    }
    const paragraph = [line]; i++;
    while (i < lines.length && lines[i].trim() && !special(lines[i]) && !(i + 1 < lines.length && lines[i].includes('|') && tableRule(lines[i + 1]))) paragraph.push(lines[i++]);
    const node = doc.createElement('p'); inline(node, paragraph.join('\n')); container.append(node);
  }
};
