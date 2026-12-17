export function networkSVG(){
  const columns=[[31,68,105],[20,44,68,92,116],[20,44,68,92,116],[31,68,105]], x=[29,96,164,231];
  const lines=[], nodes=[], pulses=[];
  for(let j=0;j<3;j++)for(const a of columns[j])for(const b of columns[j+1])lines.push(`<path d="M${x[j]} ${a}L${x[j+1]} ${b}"/>`);
  for(let j=0;j<4;j++)for(const y of columns[j])nodes.push(`<circle cx="${x[j]}" cy="${y}" r="3.2"/>`);
  for(const [j,a,b] of [[0,68,44],[0,105,92],[1,20,68],[1,92,44],[2,44,31],[2,92,105]])pulses.push(`<path class="pulse" d="M${x[j]} ${a}L${x[j+1]} ${b}"/>`);
  return `<svg viewBox="0 0 260 136" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><pattern id="network-grid" width="13" height="13" patternUnits="userSpaceOnUse"><path d="M13 0H0V13" fill="none" stroke="#16405a" stroke-width=".4"/></pattern></defs><rect width="260" height="136" fill="url(#network-grid)"/><g fill="none" stroke="#25d6e2" stroke-width=".45" opacity=".3">${lines.join('')}</g><g fill="none" stroke="#8cf9f2" stroke-width="1">${nodes.join('')}</g><g fill="none" stroke="#b5fffb" stroke-width="1.5">${pulses.join('')}</g><path d="M4 16V4h12M244 4h12v12M4 120v12h12M244 132h12v-12" fill="none" stroke="#4dd7df" stroke-width=".8" opacity=".7"/></svg>`;
}
export function gaugeSVG(i){
  const icons=[
    '<rect x="15" y="15" width="10" height="10" rx="1"/><path d="M17 12v3m3-3v3m3-3v3m-6 10v3m3-3v3m3-3v3M12 17h3m-3 3h3m-3 3h3m10-6h3m-3 3h3m-3 3h3"/>',
    '<ellipse cx="20" cy="20" rx="9" ry="3.5"/><ellipse cx="20" cy="20" rx="9" ry="3.5" transform="rotate(60 20 20)"/><ellipse cx="20" cy="20" rx="9" ry="3.5" transform="rotate(120 20 20)"/><circle cx="20" cy="20" r="1" fill="#a5f8ed"/>',
    '<rect x="13" y="16" width="14" height="8" rx="1"/><path d="M16 18v4m3-4v4m3-4v4m3-4v4M15 14v2m4-2v2m4-2v2m3-2v2m-11 8v2m4-2v2m4-2v2m3-2v2"/>',
    '<path d="M13 25a8 8 0 1 1 14 0M20 20l4-4M16 24h8"/><circle cx="20" cy="20" r="1" fill="#a5f8ed"/>'
  ];
  return `<svg viewBox="0 0 40 40" width="40" height="40" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="none" stroke="#2bc8cc" stroke-opacity=".55" stroke-width="1" stroke-dasharray="7 3 2 3"/><circle cx="20" cy="20" r="15.5" fill="none" stroke="#f4ad4a" stroke-opacity=".7" stroke-width="1" stroke-dasharray="7 90" transform="rotate(-75 20 20)"/><g fill="none" stroke="#a5f8ed" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round">${icons[i]||''}</g></svg>`;
}
