/* 30/12 : horaires de cotation et jours fériés d'un symbole chez le courtier (lecture seule). Usage : COMPTE=… SYMS=XAUUSD,GECEUR node verif/horaires_ct.js */
const CT = require('../ctrader.js');
(async () => { const acc = process.env.COMPTE, c = await CT.session(acc, false);
  try { for (const n of process.env.SYMS.split(',')) { const s = await CT.findSymbol(c, acc, [n]); if (!s) { console.log('[horaires]', n, 'introuvable'); continue; }
      const sem = (s.schedule || []).map(i => { const f = x => { const d = Math.floor(x / 86400), h = Math.floor(x % 86400 / 3600), m = Math.floor(x % 3600 / 60); return ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'][d] + ' ' + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0'); }; return f(i.startSecond) + '→' + f(i.endSecond); });
      console.log('[horaires]', n, 'fuseau', s.scheduleTimeZone, '| semaine :', sem.join(', '));
      for (const h of (s.holiday || [])) { const d = new Date(h.holidayDate * 864e5).toISOString().slice(0, 10); if (d >= '2026-12-28' && d <= '2027-01-05' || h.isRecurring) console.log('[horaires]', n, 'férié', d, h.name || '', h.isRecurring ? '(récurrent)' : '', h.startSecond != null ? `ouvert partiel ${h.startSecond / 3600}h→${h.endSecond / 3600}h` : 'fermé toute la journée', h.scheduleTimeZone || ''); } }
  } finally { try { c.close(); } catch (e) { } } })();
