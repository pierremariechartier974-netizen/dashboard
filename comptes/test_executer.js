/* 19/12 : passe un ordre (entrée confirmée ou ordre limite) sur un compte de test par association d'actifs.
   Usage : EXEC_PROFIL=<nom> SIG='{…}' PLAN='{…}' node comptes/test_executer.js → une ligne de résultat sur la sortie standard */
const EX = require('../executor.js');
(async () => {
  const sig = JSON.parse(process.env.SIG), plan = JSON.parse(process.env.PLAN);
  const r = await EX.execute(sig, plan);
  process.stdout.write(`${r.ok ? '✅' : '⏸️'} ${EX.PROFIL.libelle} : ${r.msg}`);
})().catch(e => process.stdout.write(`⚠️ ${process.env.EXEC_PROFIL} : ${e.message}`));
