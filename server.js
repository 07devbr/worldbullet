// =====================================================================
//  Servidor do WorldBullet (multiplayer) — Node.js puro, sem instalar nada
//  - Entrega o jogo (index.html) em  http://SEU-SITE/
//  - Liga os jogadores entre si em   ws://SEU-SITE/ws
//  Cada jogador manda a sua "presença" (posição, tiros, estado da partida...)
//  e o servidor repassa para quem está na mesma sala (mesmo código).
//  Quem não está na sala recebe só o resumo (nome e código) para a lista de salas.
//  Também guarda as CONTAS (usuário/senha, amigos, presentes) — veja a parte "CONTAS".
// =====================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 3000;
const GAME = path.join(__dirname, 'index.html');
const MAX_MSG = 16 * 1024; // tamanho máximo de uma mensagem (presença tem ~4 KB)
const MAX_RATE = 40; // mensagens por segundo por jogador (o jogo manda 10)
const MAX_PLAYERS = 300; // jogadores ao mesmo tempo no servidor

// ---------------- site: entrega o jogo ----------------
let gameHtml = null,
  gameBase = '', // v323: o index.html do jeito que está no GitHub
  CDN_OK = '', // v323: endereço de fora (Cloudflare) já conferido
  gameGz = null,
  gameBr = null, // v232
  gameTag = '',
  GAME_VER = 0; // v134: número da versão do jogo (lido do index.html)
const REIN = { ate: 0 }; // v134: aviso de atualização (o servidor vai reiniciar)
function loadGame() {
  let cod = null;
  try {
    gameBase = fs.readFileSync(GAME, 'utf8');
    const mj = /<script src="(jogo-[0-9a-f]{8}\.js)">/.exec(gameBase);
    cod = mj ? fs.readFileSync(path.join(__dirname, mj[1]), 'utf8') : gameBase; // v323: o código do jogo fica num arquivo à parte
  } catch (e) {
    const f = /jogo-[0-9a-f]{8}\.js/.exec(String(e.message));
    gameBase = '<meta charset="utf-8"><body style="background:#0b1020;color:#fff;font:18px sans-serif;text-align:center;padding:20vh 20px"><h2>Voltamos já!</h2><p>O jogo está sendo atualizado.</p><small style="opacity:.6">Falta no GitHub: ' + (f ? f[0] : 'index.html') + '</small>';
  }
  const mv = /const WB_VER = (\d+);/.exec(cod || '');
  GAME_VER = mv ? +mv[1] : 0;
  const ms = /SND_URL = '(dados-[0-9a-f]{8}\.js)'/.exec(cod || '');
  SND_NOME = ms ? ms[1] : '';
  montaGame();
}
let SND_NOME = '';
// v323: arquivos pesados que podem vir de fora
const pesados = () => [...gameBase.matchAll(/<script src="((?:dados|jogo)-[0-9a-f]{8}\.js)"><\/script>/g)].map((m) => m[1]).concat(SND_NOME || []);
// monta a página: com o endereço de fora conferido, os arquivos pesados vêm de lá (e, se falhar, daqui)
function montaGame() {
  let h = gameBase;
  if (CDN_OK) {
    h = h.replace(/<script src="((dados|jogo)-[0-9a-f]{8}\.js)"><\/script>/g, (t, n, q) => !CDN_TEM.has(n) ? t : '<script src="' + CDN_OK + '/' + n + '"' + (CDN_CORS ? ' crossorigin' : '') + '></script>\n<script>window.' + (q === 'jogo' ? '__JG' : '__D') + "||document.write('<script src=\"/" + n + "\"><\\/script>')</script>");
    if (CDN_TEM.has(SND_NOME)) h = h.replace('<head>', () => "<head>\n<script>window.WB_CDN='" + CDN_OK + "';window.WB_CORS=" + (CDN_CORS ? 1 : 0) + "</script>");
  }
  gameHtml = Buffer.from(h);
  gameGz = zlib.gzipSync(gameHtml, { level: 9 }); // o jogo vai compactado (metade do tamanho)
  gameTag = '"' + crypto.createHash('md5').update(gameHtml).digest('hex') + '"';
  // v232: brotli (uns 10% menor que o gzip) — compacta em segundo plano pra não atrasar a subida do servidor
  gameBr = null;
  const fonte = gameHtml;
  try {
    zlib.brotliCompress(fonte, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: fonte.length } }, (err, out) => {
      if (!err && fonte === gameHtml) gameBr = out;
    });
  } catch (e) {}
}
// v323: DADOS_CDN no Render = endereço do Cloudflare Pages (ex.: https://worldbullet.pages.dev).
// Só usa depois de ver que todos os arquivos estão lá; enquanto não estiverem, o jogo sai daqui mesmo.
let CDN_CORS = true,
  CDN_TEM = new Set(), // arquivos que já estão lá (numa atualização, os que não mudaram continuam vindo de lá)
  cdnEspera = null; // a primeira conferida (quem acorda o servidor espera ela, pra não baixar tudo daqui)
let CDN_MSG = 'desligado (falta DADOS_CDN)';
async function confereCdn(vez) {
  let u = String(process.env.DADOS_CDN || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!u) return;
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:' && x.hostname !== 'localhost') throw new Error('precisa ser https');
    u = x.origin;
    // o nome do arquivo já é a "impressão digital" do conteúdo: basta ver se todos estão lá
    let cors = true;
    const tem = new Set(),
      falta = [];
    await Promise.all(
      pesados().map(async (n) => {
        try {
          const r = await fetch(u + '/' + n, { method: 'HEAD', signal: AbortSignal.timeout(20e3) });
          if (!r.ok || !/javascript/.test(r.headers.get('content-type') || '')) return falta.push(n);
          if (r.headers.get('access-control-allow-origin') !== '*') cors = false;
          tem.add(n);
        } catch (e) {
          falta.push(n);
        }
      }),
    );
    if (tem.size) {
      CDN_CORS = cors;
      CDN_OK = u;
      CDN_TEM = tem;
      montaGame();
    }
    if (falta.length) throw new Error('ainda não estão lá: ' + falta.join(', '));
    CDN_MSG = 'ligado: ' + u;
  } catch (e) {
    CDN_MSG = 'tentando ' + u + ' — ' + e.message;
    if (vez < 60) setTimeout(confereCdn, vez < 20 ? 15e3 : 120e3, vez + 1).unref();
  }
  console.log('Arquivos pesados:', CDN_MSG);
}
loadGame();
// ---------------- v299: dados pesados do jogo (modelos, sons, imagens) num arquivo à parte ----------------
// dados-XXXXXXXX.js fica guardado no celular de quem joga por 1 ano: só baixa de novo quando os dados mudam
// (o nome muda junto). Assim cada atualização do jogo gasta ~1 MB de internet por jogador, não ~6,5 MB.
const DADOS_JS = new Map();
function dadosArq(nome) {
  if (DADOS_JS.has(nome)) return DADOS_JS.get(nome);
  let raw;
  try {
    raw = fs.readFileSync(path.join(__dirname, nome));
  } catch (e) {
    return null;
  }
  const d = { raw, gz: zlib.gzipSync(raw, { level: 9 }), br: null, tag: '"' + crypto.createHash('md5').update(raw).digest('hex') + '"' };
  try {
    zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, (err, out) => {
      if (!err) d.br = out;
    });
  } catch (e) {}
  DADOS_JS.set(nome, d);
  return d;
}
{
  if (process.env.DADOS_CDN) cdnEspera = confereCdn(0).finally(() => (cdnEspera = null));
  else for (const n of pesados()) dadosArq(n); // já deixa pronto (compactado) na subida do servidor
}
// robôs que só conferem se o site está no ar (UptimeRobot, cron-job…) não precisam baixar o jogo inteiro
const ROBO_PING = /uptimerobot|cron-job|uptime|pingdom|statuscake|betteruptime|hetrixtools|freshping|monitor|healthcheck|render\/|go-http-client|python-requests|curl\//i;
// ---------------- v196: APP (PWA) — dá pra instalar no celular e virar APK (PWABuilder) ----------------
// ícones do app (PNG dentro do próprio server.js: não precisa subir arquivo a mais)
const PWA_BIN = {
  '/icon-192.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAYAAABS3GwHAABZEUlEQVR42u19ebwkVX3v93dOVXff2333mWEYQBl2AYFBVhUlRMJ7CQEiRFCTJy4oavJc3jPxYQz6XN4z0acmGsUtPhcEggbc8gxKiLiQARmGPWyDAsMszN2m773dXXXO7/1xqqqrqquqq7r73rkYaz4FM/d213LO97dvhJU7aGr0ZLln/nYGoPwfVisXy9Lwo8/T0M9l6NM0cKQAHazBUoCPB0j2d1vGb46+tq3P77PSoK0CpDT4cQH8O0HcJiB+2Vo89IGFxrUq9GE5NXoy7Zm/Xa3UxtEK3ENMjZ4s9szf7vo/mJg8/kAFvAwQLwb4FACHE0SlE7r6N8D/NSAEgkjYHd0A8DBAmwH9Ewn8cGZ665P+76dGT7b2zN+ugb5AsE8JQFQrF5NP4bXJE/aToN9l8AUAfosgRmJAZ4C190j+c4nfAP/XghB0e3MYAAkAFCYMht4L4F8IdIMCf78+fddOX0NYaFzLy0UIy0EAVK1cLELAP1aAXgPwHwuy9mPWHuDZE3NmMfp7lt+A/lmoHnGb6YEAkgQBIgHN7k6AvqrB/7c+fde9IULQg97sgRKAJ7ZcH/gS4p0AXk0kStrgXYU4O5nbc87H4Ngjc8bvBn1wwaXjfQA4XkEBn7Te1MNe+HvP/j88Lk9SkASzbgH4uoL+Pz4hhDG2mgggePva5AnrJMRfAHgTkSixAb7rGbO0fIBcDQc/SwzTVf9cbJglWdQmhKsU9Afr03ftSuGCvenp/V6gWrlY+uJsbHLT6yTEFiLxpwCXmF1fzbEGszq8CsDPGed/pGdY1v0hDzNsMMQlIvGnEmLL2OSm1/k38rC370jWF0e1yRM2SNCXiOQ5zBqAViHd/lnO8fk/uBtz1UgEDQhJJMCsfqDAr6tP37W9X5WI+vgeAdBjkyeeA+DvicT+zO6AVZ19CUD+jcG6+u7LACsiy2LWTwN47dz0nT/wNJmexA/1oTbp8ckTrwSJ9xmuz6r/oNW+BCD/xoPzrLmfwRqRAFi/b3b6zveHcbmcTyX8G4xPvuBzkuRlyuj5NAh7YmWB+BvX6b4hiIHdRwNgSZZUrD4/O/2LN8YxOuinEUblOX6CYH1WQLxCw3UGZ+D++oGfer4v7SNSpWejbeAKWLaGvo7hXj43vXWmCBFQEbVnbPL4MYL8gYA8WcN1PfA/SwDJy7ylvMIKG/0aEMOg7sGugGVpqNsZ6py56a1zedUhkTOyCwCaYH1eknWyhmoBwmrbwv2cwGCu0y2Y3P+1sj9JK3oWW4F9vY7LvffC0lAtSdbJBOvzALSH2a4UJvP4+Rca12pP5/8jZTw99urkyrxsfGq1hp7yPS+tcukwiOuRZGhXknVseWj9AXv33vTtauVi6bj3cc939n2sE5MveJ8geaVm5QBYheBfnms9m0Cff3VolRLCwK7lCJK2ZvX+melfvK9bnIC6cH41OnnC2Rbsf2Zo15MY9OsF/JUBPK0ii2XwBLGqCIEBKIKwXDi/Mz99100+lovcTQDQtckT9rNhbSXQOob2Mje54ENGEp5Q/PtZiXDdEq84I1lr8AYsPct8WMmGNGWsXbd9oT6TEzl2rZ6xpgmCGLzLgXu8l1qd6BkSGXspbFhfFST2Y2jtpTb08FI0AJhQxsbkNdji3J6Ds9enyWs2LpeO3+/9k9eAU9Yuj7XBfVpN/WIlIB7B0FqQ2M+G9dV29nEOL5CXYKTGJ1/wx4LE2ZqV21+Ed1AJUv1cp/3dQYC+J9BSsbNfwuiVGAa51vs2sY6kZuUKEmePT77gjwGopOS5JJKjscnjxyTs+wFa5z2E2NfCGuinEKkP2UOrSw0quhLMg7iHWCXZ9r0AgADwLgXnaC8+EKEsEeP+AoAWsD4gINcDmgeX4rCS4G+Xkhblink5cRE1ZJARjcJe+x4kS+d1ey3N3efpJgLQLCDXC1gfgIkPiETS8soYeWrqpCOY6d6Q3kT72jvTu38j69FVYU5PzxIjmHuSDDLjejwgO26fSAKf42siPnbPnjse8mrVdVwCGPOZcYWAsLwlelaCn7w/6cBXHdwxD7ftlQsLop7OXqVPLknS8e6qgymkryfj2YMLEMAsICzNuCLuWqII95885SgGb4EJdvXA/ffFS3Jhjt9NtemF9wha2bCZ7qLccw+rG71kXonQr1dwRSSBLwUcAm3aM735QV8KCAColB4T5v31GyxYZeNHNTjJf3KfGR1c+Bptzw5BxODf/ozhbD63E5SeiSKQnqHSjZt3VUaJI39POpM+W1SqZEkBium18XcVEangrVuCdBERicDLvs8DwBoBrC1YZYZ+AwD2MB98hsenTlorWdxLoLWmbUkRlsYryPWLxzFTo30EcIrYz8vVCQQijX1xMIsE/byYtCBI4+ro1ZboizvTCkoCZoIAg3cr0sfO7rljNwASU6MnSwCwmc+VkOu8oBc9GyqxlgP8+XRwCrh2EfBTzj/5XbS6/RwZ38t6J4aCoMGv7+rzEhExtJaQ62zmcwFgavRkKRqtQ9gIPHFRb0/EK8j5uaf4bxj0RsyrDvD3C/owgNPUk7xBsNTvZxBJUWKIEwGRCtanaHAt+nvuS6KvAPbYwzoarUOYAGBq6qT1YPEwgFqxBIyVBH9/rsgsjp9Hb09Xf/ato5sZXdUgzVRIPepHLeJ9og5R0WShOkgfvmfPHTu8ii5xtoSsKbiKcqc9cJ/lnMVTnCglnS6NYsPcLAz+JNCHuaYgjoAq/Lu8gBeh71iyt7VyVTgUxenuzDD/5U5vjS8VwoTQ/h11EINRi2To58mpcpSyRxz8uyiTE30w01wbQwxWElZNAWcD+KoFAILppZ5o5WIt7Xp9WFE4hYFypEyJTPemDFSFJJdpnNv7v88CfDbIGS1lALnQ5FDxXjZ/IatNqBVp7l+S+Ykj/LwEihBE+B3jUoHBEERgFpmMxCeIrLQ16q8AcVklAQFMIAimlwL4qlWbPMFm4HTOnfOznGqP7nlJBHU3GNO4fZEcoDTQN1xGU7UBbtkK64YY1YqFYw5qI/jkg4Yyn/P2J5aCv9/3hMJCw8WuJYLryIBAyhKoWPkkhf8ecU3Hf2+fEAgERtu+SSKE8Fpr7g5FTt1fsYzMtet3hSffT69NnmDTmslTjwVwB4DyagP/IIHfjePnAX0c8I2mAeVQWeOQScLhGyw8Z2MVxx/WwNS6CWw6bAYAUBsPXbhbPZ3T/mt91txvyyMT2LNrBlsfqeBX2xbw8HYXj00zlpoGSJWyQsWiDoJIU5uSvKJJEqEbIcTVo2I7L/a1TdAEcBJNTZ1yvmR5gzavQstDALwsmZu9gL8f4NdbHHDiw9cBxxwk8ftnS0ytm8BpR8/CrqEdQFUAXNPCiUPzTlSXpZCh6BRJLxHdil7XqQO33T+OPbtm8J2bFO57QuHhXQgkT61EAyGE5SUCscyNC7MfR0CQInWBRUzHe4413b1InpbRQJHBolNopoj2jNew2O0G/DbI07l+GPQCBA1OUG+MHj+7IFAqaWzaYOP0k2s4/rAGXvZCoDZJ5rGdWbAD6AUDcD/E6D+nCBkxomD/M1aAbppl1B6BWDZwxkmzgE244FwL9WmJH/4M2PpIBT+/vY6tT7totQSGKzqwH+JqkgBBh9aDub1GYbXI96BneZP890wmBBmUYvl7uwoSzDWBJDEdT2smT/0HCXmRhlJ5ukSsRIwgDH4f+BqEktCZLr00fd7/OVGnHh8/fG6/6ACtlsDh64Azjq7gvPPG8KLnz0LUDBfmJkyVNBdLN+6Wn5/3Gv4J8hrUlM3u6Trw03vG8e1vz+HW+xt4eBdQKmkM252E0CmDOfKMaWudtQdJkkF4sNKrp9hUCUipoK6nNZOnbpGQJ2goPdjc/8GA32WCRYxqSWN2QaBc4sQNSAJ/EsdPA78P/L1NAeUCJz9X4PJXWjjlOMaGjcKoNEswbILaeTOZAPVAEHyWu7cSY9fPXwx9F9kE5n8WDEgJYMgQw/ZtGpvvJnz2Gy5u/6WGtICRss4khDgRpAE+bQ9aWoBd8+VyieFqWo1EoAWkUFB30drJU38hIE8cLAEMjvMrF/jiu0s45TjG6a9rod4gDFc0HCUGwvV94M8uCFi2wrnHlfD7Z0v83pkEewzgRUA73nVE5wKFp5sBHgDtTr0d3uo6daDZSn7mcomMHeHvRMyegOMRINrN5xOfRxsACxugYcCZA753C+M7Nyl89+4WXEdivFqMELpJA1tqLDYExqsaX/7A/vjYp3fjR790MG4Rmq5YbUSgBaTQUHfS2slTXYKQ8emMJnFID9AdxanOsQ7dmBTAEo6r8MV3l3DB+QQo4NbN47j0vU9jdkEERJDF+SUkNKlE8IcNW2aJ3z9e4tJXr/F0awB1AzYhOjlvWAWR0vOfeSoGLwILCxx4bnY8WMJOS+BX2xYAAE89w1hsJSfgDZckDlhjbvacjVXs52qsP6oVeJSqVQINh7xFTfOMaSoYM6C194w1851b7xjHl7/+DL6z1aQ/xA3mOBEIllCeHZYmCeLgP+P0WdR3My76Uxc/fcrBpLSwpDgggGwioC746W1KpY/pGM4VrZs8nVe2y5ru4FiiI3OfoV0dgN/xOj3aY8CtP28TQa1McFhDsoDycmFk2IxJSVSzJMNVhHqDAlXngnO9BOsF80yUxO3DnDWkc+/YbVSNrY9U8NB9dTwxq/DUPAOK0XIFSpYOgTx7XRdb7U0OvisJB4wSDhqXOOIYY4Sfchxj/VoRtUk8SSVEQhtl7aVCV83PbvguB6pRrcLBmqT5TNp7o6CZgjW3SaDe5Aj4nTnAHjZu3Iv+1NyjXGJobXXde162CtyUppErSQBUQKJ89r/LAPy2h2lHGSLYvk3jjMuahggqDK1Ex6YngT+s7mwYdfHWs8bxxrc6EDVAz3vSQyTr14IAqhhOX99tOPzNP1vCli11PLq7FQC3IgSEpVC2tXfPEqIR3Fbme6d9vukIaFeioXVASIeuLWHTphrOeuEQNh02g9paAhyAGzHbI0bEACBGDfF+7tM2Pn3zLLbPW9lqUcwVqjUgpEa9QRivatz6+TI2bBTBfikFSI8I/ugdLn7yKGBZlFN/EPuaAPYd+BUY4yXCv35BYMNzBJx6mwCSiGBuwUK1otob1IXrNxXh946T+MB/E8a49VQdKZPVB1+PRhO49c5x3PyzJdx6Wx3bnnECwA8NORHgZoE8DnB0pDjk+66rWlhasgOC2LjGxhmnGWI448RZoNy2X5LUuOCda2Yt3/sxje/drVCWOaUBaSw0JMaqbgf443t168/HccE7d8K2ZAElemWIYNURgE0aSw6hWmZ87X+ta4vUDCLY2xQYKWu4ruwggLB3Z22J8aH/WjY2RRNQje7Ar+9m/PBnwHduUrjtARd1DYyWDIe3ZCkRsN1A3uuRdi9XtdB0BOZbEjUBnPY8C79/tjSxirXUnRAqxo654UbGe/6mid0tSvcWsYBlqWDN84D/dX/xDOYbBBK8+ghgv8kXcnYHgOUqZtFdiWBimPClD67pSgQvfYPGXEsZIlCUqPKcdaTAJ6+U2LBRpKo7SkWB/7UvlXD9HYuG20vCRMUNwO2q1rIBvRfCCD/XTMMCFGPjGhsXnTSMP3pdK0IIcaIPq0Xbt2m87f0KN/+7TlSJLMnY2xQYK0kjpXOAf3pRYdgmOBkR5f4AT4WKklIJoEj6KvcIfs4pDcpSY6FpiKDbQm/fpnH2G1rY4xCqJUMElmS4rkRTM958/ij+8s1NkA2oxWQAEAE00gb+1f+2F7+cFhgtO6h6mWc+B+4F+KWCKdEtRT1LCP/5Fhou5ps2njup8apTR9qEsNcz5hMYgBwG2AH+52fK+MyN8ygLgmWpYE0XWgJTNuOmL5S67slL36Axs8iolhlNJXJx/d6TH6innqgBARRtF8jLWA9ge2qMEChMBPMtYHxYYXZRYnxY4QNvGcYF5xN03dw2bdMB4IbvMz71NRf/vkNhfFhFgJ8X9CW5vGV+eQkj/MwLDRezixJHrpf4kz+ycMHveu0CUpgBBCBqRiV6798tBms5uygxWkJh8PsSxmGxbGOri6ZY+ETQEwHwMhfD2CE9vigRnHP5ErbPW9h0oMBX/kq2Px9rjxreaN8IvOW+FoZLXAj4RQFf6lJl1mIaKEHECWGxRTjzmFLgBEhkDAw4ur2m/+XPFLY8qbFh1MUPPjvUE/jzEcDKEUFAAOsnX8RFAN2NULKuRYmf16ngDxNBw5EYrXAuvfPLX38Gn7xSojZJHV6kuKi/6m+NG3CxRVg7Kgei0nSAXPQ4Sk27uYmjiMq0e15huMR461njeNOfOqmqoaMAuwbUpxlve78ygcIc9th8g1CxVQT8aURACYDnPkDOBe2BfUoAecAfJoKmEhgpIZUItAZE2TARdkxeTZizBZFRb7Pe9QGF27Y5mKiqXCpOGugjgI+BXVC/DbDSiSKNIPIQg6tamFmQOG2jjb9+r5GUaq7TU6S1yV8i20gK3YyuaRz8e1vGftMZgr4bEawoAcS9QKsN/OHFLkmBvS1gquSm6qF+EhrFMivZn3Dg6bYf+nQLCw4wOtobtw9AHwJ8GOxiwF68MKAiROERRBIx5CGE+XmgagPveauXclIPrVWXNe1wQrQsjJSAltKJz70qiWB9AQLo0liv0IZa5GZrgiINjAINR2PU1gER6PlswDEDVAKcBvDhL5Txle/OYNKWkEM9cvsE0Gfdv9Rj46xWhs7sAytODL1IBbUETDsK/+XcCVzxhibsCsCt7NRsrdtu07Pf0MK8I1CxRQT8aQScKJHYGqDrsxABvIjzJbbpVC0+OwEuWe/3Kd4iF0QSzH7DWmn69rD5fxYRjA85+Lv3HYAzTpyFbiWrG8wApElQ+5MrXPzoQYUDJqkv4GeBPi/YhYylFijdM1F0EEOPhPDUNON3jrfwySslqlWTgJhEBJoBUTKR8be87ynMLtmZ4Pf3kjm6z8wqAH5SslqW/tA5limp8UL3BDqRj9I4R9tYKpSd187TlyHgy2DB0gFqFnp8yMH2eQtf/voz4IwqEybAdYC3vV/h1kecwuAvEaMkJSCsoHGUEDHVjHRwhgGedSYRRJ7PJ97Le56gsZWwUJIy0eOUZbwfMEm45b4W3vZ+Bdcxa5e2tMyML3/9GZNDNOSgpTRKMiPQxZ37TKHWK1TI+9MNc/nni4l92fLQzgiNJ3F/f4FLUmB2UWLTgSa6C53RDN3TU08+aAiVDD0lDoxuwI8DMQvgFlFPZxaBJD5DTkLIIoLhEuPSV68xtRApEoC8osJPXmn2YHZRRvYmz17mwcBKtFAUKzOOIUs/V4XAb8S4xviwwlf+yrg62U3eKN9Iu+FGxqdvnsVIjRKBHwZEFvCzQB8Hu20hOElyT2f4GnGiyCKGPIQQf+/w8eWvP4P6boastAtw4mWb7Jqa6K/8lQmShdWfvESQtPcrPSpE1oae876V4v62YEhCcJqFEYXAX4KLhsv467cN4eTTBJy9gBXzAhFFwf+ev2miNiw7gC9FlONLDyx+GnHYJRhXb8gzBKxQ705pGe9J+JVKwhTKlwQi797t9L/jd5HwrysFILh9T1O7QCBBgSooiaFAkSIZIoBJQEKb63syU3rXVJ7NULIEHn2SsXUL42UvFqhUCcpLpPPX1r+e0wTG1xM2jNr4/k9dDEsN5fFUKQiKuaM9LSLqrwg6YYTP9JpjGvjcHjk69Nz3pXUp5q4TrpDzZxTqD+B3bOfUHr4BN4UVAXcJLnYuSrz55aO4/LUq0QUKLyFUjrbBH+f8EY4vJaQQAcJEAvCl90xJwCfJEdDHgR5pdVLgCH83ThjUftyAGOKEIIkTCYG9L0phTh+kYSIYGWY8vB24937gt08nVCYJaHklmqHe4VIAzhJwzPGEvTNV3LzVxZitIkRALKEjLm+RkWZNoUyxfvHW/r3I6sW9YfLF3K1LQP8zSBh2pGef7qr3W7AgZPRzDUfjJYcRvvZ3Ftj1GjlSyM9fBurzJmp58kFD+OKP6h2uzjj409yZcY7vg749hJMjXD5Vx+2zz4aToSW0dLiFSqgxlgfqsGfJ9x4luU9bIT3H9xKVJOOZGcLpx5hS0SC6PkrgZpvgmY2xTBbjj97i4sePMCp23MMl4MLtMIizim6c1AldxWf4ZKXYpRKA7km/SlF9qHu1Vhz8BnjRz5XgBcAOFNBLbbD6m6AUcNl/d3DrwxIV2erK+SNt00WnKzOu2+cBfhbgLcrnc3BZFyKIJEJwQ+qHTwhhF6rW6UQQJgTldWqcbtk443CFz3/UhpSIMB+tATEEbH/SxARasDoIAEB3Ioi5eB3GwFShNCKQIyk2QG8TqJI/K3Nxf04FfwkuFhzgo+8o4eTTBFQ9mrfiasAaBT746TL+8edN7DemUC5Ror4fqDyhkUBhri+JM1WdsIoTBr2vS4fBXnSMUtb4I58h+feRog3giP5M6aqRYB1RiwLbAEhViYRtaiSqFY17tgP1hWH81pkKbqP9vkSAagFj6wkHjEt85ycKw7KtCpFgbz6LCKlDIrF3c3Q46+CkQJqfMFMFKpoKkbyZCYCneBpEQo8ZjwBKcPFMw8a5mxhf/JQFNR8FmlImt+eGGxnv+huFqVqUk5VDjXhsWyeqPLYmkFSJ6o7P8ePcPs7p83D3ipVPAjRcXVhKxCWDLxXiEsGXBqwkHMGJKpHjtJ+zydGI/Z66xF//V1OvreaijEh5ttfr/8TFd7cQ1lScQBrohHoAJx5kSArysejBBVMgJrWcBJAH/EkEEFd9KlYTP/jsEPbfn8AtCjh2WPS+/O0O1BIiOn8e8PucP0vdyQJ/GvDzgj3vkUYUYULISwQ+IWTZBWlE4K/xtz5hd6iiWgNUYjz9NOOcy5fQcMuJqlAqAQyICIoQwD6eAp8N/hJczDcIbz1r3OT8NCmi9/tZn1d8WGFvnXODP+7Xj4Pf98OXRBT8tmyD3yLRAf6KJYJz0EfatcPPEX4+n3BLoh2HiMcRkuIGSWsWXks5BOytM674sAI73h5wm6HoJmHDRoG3njWO+QahFNL744zN3tfjdYoQwHJx/6xjr2tj00Eab3yrA11HZHaN1qaY5aq/tXHrwzJi8HYDf5Kh6weakrh+XuB3M8IECKUSMk//c3mIoQgh+BItHFALB9GCSHIOIhipEW59WOKqv7VNS5nQtpLXK+mNb3Ww6SCNva5dDJFJ9SAFcVMEqyLvZEIOTXjNI2JSxVbo5924P7PC5a+0IGomLC9C4JfDJhPxiz+qY+2YkyxdEtQewOj8fhQ1DIg0rp8E/DSOnAZ0q8SwSt03xv9cHsJIeoY4ISRJgzDB++tga0peKzsZfGvHHHzxR3Vs36Yhh0OF9V5Xa1EDLn+lBWaVXwqkYCaPClQUn+2Bhv5fssMFCaM8RSb3T6RaFgBp2ETdVR9H4HeOE7jgXDKGb4LX7L0f01hUHOFS5YTus/6GlkGwNUGWONGvn8T104CfBvq8QC96hAkjixjihJAkDcKuXH8NZIlha0LZDx4lYCi+vouK8d6Pde6zlICaBy44l/A7xwnMO6IrEdhEhvsnjmjSXaRAMeyGsb7PbYD0ZDgTgEFCcpsYNQXsP79PJeb3hDlXGPz+RucBf5KBmwb8LNCXWPZ1ZhFDGiEkeafyEkF4rfy1S5MCIzXCz+9TuOH7DDGanDd06avXRLI+Vx3ODpx8CfdW6K6L6f+efpfl8oxz/y9+3Ip6GWB80vV503Nydkl3cPww8P3v+eI9Dv40fT8MnCTQZ4G9KydPqZGUscQ0FY7sxuoiWwn5Um6LOoKXcc9RkscozVOkWgTHy9QMB83C3iEAWFx0MTUpcP3fWh01BL6X7vXvcPHPd5sipnCQLNU12pMqJHoqoLcGTVGCdN/XcNnCpa+eBMRssKWup+qIGvC1L5Xw0K/2ojoisRASrWVbo+Q4MYJgoDIaDJWLpxlngX/J1VhydafP3xWJHLcFZXR2jxB8sEfBzSkGfzKou0XlG65GxRIolbiDCCqWQH2J4JBZE+2U4ISGkLnMUKFmvE1wCOjtXBrfDWqiwtH9lUPAfdtNL6XL/9yJxAb8sYuXvnoNvr91GiahqD9s9RIXyGRI3SJl6ZJBRP7mR/g0i1QisEiCu3SGa6gSTn2uwmlHzxru73OT8Y0eyICd1tO48KVjqK3J16vnka0Kc84CSqHMuiS1J67rv+DFG3pa1F/+YjfKdrGI+eEnru95E3ftnsXuRxsBEYSJ5tgNErVR44nZaQkA2WtWf6aVBZNQPEBjzlVoLDJqJeD6OxZx3jZpYjWOl4AnAL0EnHb0LE59rsI9T5Y69P94ZziLovGKNAlgosr9t0qxBuEn9cEfB76AhBA6syViXP15xrFx6R9asMcQZHuyAOQRX4H0WMuVXywGkM+8++X45o17AwLIAn/FEphpuHjBizfgzf/7W4XB+MDP/wGfue0TKNvdV65sEZouY6RMeNWffx5jE1M9EcBn3v1y7H50R2AfAECrZbxHl7/dNbPM3AFHfTSBlQXtAEstxnydg5+HseOnpV/6hxbe9Fcaa6QbqEFC6kAN8nHBEBE1UWsRmhPXZrIaGgKi74oBa9CpD/0cLVg4ai3wsheazsa+dkEKqM/PYnR8MrP8MalsjzyVx1GLAMYS1Z64sWtL4MzzXwmtdeQaee+VZCOUU1qDNx1g/XFrMDYxBaVUrnuF77d3bgb33bYDpQTGvqZiYaiswIvdxpMURBG1s26kBKpVQm2cwI7ZK4RmE0th9vJlLwSOWgts32utKKa86ccrHwlO4v5djd8G4awzhlFbS+2xRCEjkIhARBBC5Dr9zyIjVTmu9tQdFxuPquGIU17e873mFzWaTnfwG7vFEJv/fkXvd/VHLsPT87NotQzXD9sGkxPCRMdDswJEL6eInaGJNNob4aSXvFFOFK0cE15Ndm2t2dtu0eHO7iA6MllmRSPB8eBCGiUJ7w/YMsD3Z0HpYvRVswlnvXCoYyEBYPuDN/dQbsmh3BZCK2Ro2mynphu/4g1vhpQSWuvcHNk/Nhx1FlzWqDsq0bBtZ6ia/68/bi2OOOXl3maL3O8lhMDczB78261PGt3dcdFwdWADAMD6o1omVQHLm0oQr55LjMM4wFkvHELNpoL9kNrzxQSkhzGRqv7kxeyySID4vK5uEiBu/D7/QIUXPd8Yv3LAsmnHjIXFlm4TgeV0cH8AWDtUxoajzioEyA6PzlIddcftCv6myzjz/FcGxJYfFOazV3/kMjy0fW9wT5d1YPy6rDG1bmJV+NqlMB3lXnjMLJ5/oEJD5e+uHceQoMGSswiGIef6wwMBv0Wm2kvoUqD+1B3Gpk01iFpyQKXfY85tAtYC0nJrBAh1x8WRp67F2MRUYe4f/+zepXpEJSnJ9ukfI2UKiK2IVBNCQCmFm2823H8uoUrGIoFD10+nt3Na4YOVSZXetKmGRYVADRLaeIasjPmxRYiAvGHc3TMZMLhIcF6qDHuAhC5Bi1ZoHoAI1B8RMqJgA7umGbfc+I0OtaYv/28s0CW81AFfHx/EfZaEymhmC1SPNMavD+q83J+I8NDmb+Hm+2dNnCP0Tr4xPDosMFozSvoqwH/wEMcf1ogEQ7VoBYywyCShQUkC0Utv9f6HtLY61J8j9nOx6bAZcDNGAGVg892EX9yyJ5HTFjmcJqVmktQdBwcdOezp4xy4XIsetdFxCKuWyJXbhq8I1J+wSpNPJTCE8tH3fBRjVjvfvlKqmYAYS7gt8jxAZmjeKsg6hqC2N+jgNU00VCliDMcxsfz0SL3YACJ09sJ1LaP+eBQvdAnDYgiOJmw6rITaZNT74zPhHQ+WMLckjYnTw276QEsrWhEk4LIOjF+l+otmj6bkJ5VtYcDvaOy/Vha2NXw36QM//wf8y52LWD9hADRmSwxZhvuXbRME8z1ARQWZqzjzVLq3QdfhXkInPacMRxMsMRJoAkKXAnz0zsuLY3NZ3KBFjF8/sPGi07SZu4vO3PIfPbAIRyEAZj/qiS0XE+6vMVm1AkD2QmT+d6SUmByxO4zeeGDsmJdUC9sa/uduufEbmHObsG2GXeaAmIdD4Ak8QAWXyhqjzFNWvci/7qUJmmmtcsT+JTSVhqv3Boxw0JgqnAqRFT5OS4coovtnUXbVIpxyHAMOBcXmzIComHLHJ2Y0yrSI+vxsz9HS9JJGibrj4AWnbQgA2av3x/9ubU0JzgPZoF5z9KU9XXtuZg++eu0DOHKthF3WGLMlJoZHUSpFc46MB2g2d1ojCdNA+GufLnkpE53H8Yc1MLVuAi96/izEEMBL0SZgeaQAlCH+2v+bS+W/Ngm47HYdnOfjL62RVh4cW8s15gi5yvwk6k4Th69XWDtpm0hiKJNQ2kb/n58H1o4lR137KTEUIAhbAQ4GavxmHU1Ho3rkmpDvnwrFNK7+yGX4990Kx25og2N0WGDEkkFqhQB5HiCRzwL2eirN1xlv+crdXT9+1rFr8ZX/PYkNG0THwIyuBOACh66fxtpRid1zNqyB2Se6J4XGopzVM53T/MhrlefGOpqJSDork5vJ/R1NOHq9BbsG6IXOxdz6SAW2VcLiYh3bH7wZY6f/4QANM4FWS4WMX0D2EYDwQbpu7TiA7Z2cbcikPoR9/3mkTTjwdeP3n4xw//HxkY7PTwwLjNY4twdIM0PYhM13Eyaqa3DkWullqJaxsLfTmL/53qfwX94N3PT3a4pjzouQHzQhsHvOMMGGqxLtRYc1KDQ3wHTG07G1sbwUD+7qzEn6/T4viNEscMT+JUC2+2D69am8CPxq2wKGLYkGuYkR3rxH2GMSon403LDxq5bVae4sGVugqO/ftxO2P3gzbn8s6vocs2TA/f06gpEyYahU3AO048GoLj5iNbF+wg3O6oghjIPHDsBjT5Tw9E4NYee3M/yerY/umMTB+5fQUi08a4rik1/IzdH1QXTN8V5/VCtxosvCAuOJXYxSeaHH56MudQdGfejH+E0Fu0OJ6o91yGSQ1JfX1hBCgJnx0fd81OP+jDFbYmSohhIb8PtBNlczaqPCDAHk/I24oIBHZ11smBg2xnXsDBMEABy0zsFojZC3wbP2KmKbLcaeXTM4dNx0EvYN4V6wkxeDPRFAVrE8gSKd0SSJ4IxWP+lM/R8AhqQ0BpsT8/8LYMsjE5iZ1UGVlx8M6+XwNy7u+z/8xPV9G79Jbtcwl47/johySzHf9fngbdfjgW3zketOVi2U7Wh02VXFPUBCANwEpvc6GLGaWFMTGBuqRc41o1UMV4YwXBlCdUTiBQdPmgxQN6eU0WbQ3pZHJgIvVSVHyngcQ0lYk4RMrGapRoldIcL/Tgoht0FkddFdRZdmTwrrxxxsOmzGzKoNX94G9uyaQYtrfQMySeUQ3gIup/GrmhzJCq2NFpc2/ueu+8JnsGPGSuT+8aNIDpBfgbiwwJid3YvhmkalVMPIkAjOclmgZEnUhiwMlwTKtsYfXDyRW39gNpMmnUXgvh8vBM84VVNowQqYYS8YimMwDa9JGF9VRfFhURoOgDlu3UgMtrBr9+xAVBWLBFyOGr/duL9SqlDENkn9Ker7D7s+f3Dz0xEpVrM7uT9gZiUUyQFiL94yX2c8UzeGtS2BIUtgyBKw2UaVbJRtxhCVMLdk4Q1nTOKMk2YTnRZpo16pDHzvFo64WMuhoOizwgbw/ahyQKpyUwGHHcgdotT3F++0BGyrLQFmHnMK6c5hkNk2R/TyuuPi/P+8LjB+0wDpS4aHNn+rJykRLmAv6vuPuz6Hazrg/jW7zf39IFtLmUhwkRwgZuMM33w3wXEIIrTeriO9rFXCfN1c7R2vFbj8nU4u9yez17t1FLjhu4yf3iZw/GENAIZIDzuQ4fBgXOpB/KjotNL+PK/u8pGmBuaeaKBELZMNPgQ8NW1Daw0pZd+xgJptYeNvf7qrRCEizM3swS03fgNHnXZRz0Z3Ud9/2PX5T//0K881qTu4vw/+sjelcU1NYqik83uAvOiszySqtrm+QQd7TbAIh44P4bxXNLHhOQK8GCSRZaZUSJsgR0zj4u/cpPCcjRUAJpg2WpsZEEzcrqp4T0XxIkf3aZlipbfHH+lMA1gIjbEM/U8ORcWl45VG9hINtuUwHMc0u59ZnMfLfueorpmYvgqy/cGb8dgDu0BEuYzlDUedBbv8F9i7VMdkdRx7m4zfK+j79wl9+4M3495fNnHIQW3uXyqZKrN4ekXTZUwOATLHnN9wEyvUTZLaKcdNdNRAjtYIw0MMMeQAWmSqPcyA0gwpTNqEMwd8+GNl3L1lBw45aBL7eW1aDl0/jUqJOjCRFA8g0t5koaibPIw/5tgkHk6JdidQrEUkwHnFUDjkTBwxUJLAzixSicBwCYkj9heA7UB5XMU3mOqzjG1PuhgetuB3OplpLfYUDa6NjsOyLaABCKsG7dYjmZhpmZ++CnLLjd/A9F6nZy5Ttorn/QshoLXGR9/z0Q7df8SSHbq/HwNYf1QLsLwpLgUEZLVKqI1Som1G2gQpibLVHioBVpmApuH6H//7adz68C78t/OORm1NCeu9VApgGlaFcPJBQ7hpqwbs4o6Ujp9zL/lbAitboVzwmG+2ByTYtsbi4t6+o8HarWP/0fFcmZj+7+7Y/FRHglsRFWji6DWojY7nzvxUSkFK2eH69Ln/SJkSu064mgvlAEVvinSffhfg+1h8ervG5rsJn7p6D26+dzcAEzSrrSlFdP/RGmG1IG/FH6MkrNy9CcKLHlebe3VbzjkKLzutu+8/7IF5YNs8zjlr/0L3GfMy7qYX3CD1wQd2EdcngMD16XP/rAJ7PweoqHnUiznlT4x/ervGez+m8cC2edz2+E5D9NU1QfTdB/8px3E7VVwmY6Ol3V9vAmhpFxWxb3tF5vH9+7/b/uDN+PnjD+Ic7I9eje0ivv8w4d1863bYIcGTpvv7btayRYEHaKWKXOAAaycFPvDfAGAcm++ewHduUviXOxcx5zaDvKJTjvP6jpYoExv7xA1KJDrOZDbB7TNmqIRnVWVxfyMB8qVTh1t2+0c/0WAA2K86lkv9iXPhXo+1h1YKqT9h1+cTu+yA+08Mj0Z0f3vInOESy5GK6CkHCANIL9+wQWDDBoELzid88ZMWfvL1Gv7TsePY65YDzr92UnTgI4yBOD6SnCupDpYUbIb1/SSMr9ru0IM86vNtnfjFZx7YNRgV58KnH3xUz+pWONaQy/UpzX1/+M8PRozf0WERcH97KAWIvgdowFVgrjKzxLKuyy1AtwB3jqHqwIbnCHz1b2xc9DuTAIDhCnVM4/wPaQN0LNz+kwB2Jv7OdCemjj6YvUSD/SBuEfXn6o9chnu360CM93Lf8gEXFsr69F2fWx6TOOSgVuD6TPP8hF2gvXqArDHKZSRjyev4LJJtCAIgPBatF4w378o/acJpCFPgREl7v/s/FgEIEVOfnp5O/exIBVhqtFueW+XhoHlr0cS1ZmsewzXO7f1RSuGOzU+Z7Eubg/vmJYA5R+G5a8cLNb1Kc31OVq2u3F8pKuwBYmG6tn3vRu5IhQ4f649qYWrdBE4/egZWjcAL3SvBhDBeJVZGRXKUN7ud0vdeCIbWtDoIgGNvSKw74gDoO3wt8NDTrUgpJBGgXaA2Tjh4/xK2PVXG+Pheb7yAjZmdbW9KkViA4xDOOqN72aN/7Yc2fwv/cuciDlrXrrstcl+nSTjplANyB7/irs9w2kM37u+3YC/iAdIaEGVg906N139oT44VfAabNhL+5FVTuOB3KTK3Ia9nSXkquvSM54eebkGSPRgkx+IAnLNW00obyOZ3GPN/z5mTz/3/u4nGcdv92WnUzLkqlQ7VkoYflddsJMHckuw5GvyKN7w5twvVLzw/pEzBsyyHt6mb0V2zu3P/XjxAfu/+zXcTxqxyR7o4EjrrbdnWxOs/9AxOOW6qY0RqHo/RUpNBJQRDw+dclUgAYXcoke4IekkfL5Q8MzmM2ziOV7QijPsZZiCAsYMqcNzQXF8C5lS9p1iAbXNXdySz6Qc0N7MH13zr/kD39336YWO627FufDR325NO12c08FXK4TUeqQhUSsjtAWLmiC8+rX4hXE/hr8fnvzUE2KaUskh7RABotIoZ6cxi9VaE9XuUpcAvdzLqswyy2gvjt884/rAGHLS9J2UQGq7K3Sg37Ms/5XlrcuX+hI3fMBCLBuGOfX4tuF83dSnN9ekHvrK4v+8CtYcAq0IFyhNNFdjWRypYP+HCLjOGa7rjDFeEFR0+Ebc35utmjoCUJtXllzsZZSlWrxEslrljnBAczJwi2Q7Fh/Fih9iURBVu8+meJMDr3v22rrk/4Z6b4cLzIDsy57H9wZsDdSvrfnGp883v3Yf1EyIS+BopU2aNca8eIOF1aPjVtgXYtiG4SqnWMWXesc1U+UWpAWsBYzNlL7JLhfo1UCyCnDRvbHk4PGWOmBJ5wU8ko2cS7bCVkf7gc9nodXfM2aZMLl7C55jooW21Fwx9VIR1U0f8mgC/52bk+UvFWrTnuV9c6mx/8GY89kQpMH79wFca9/fBjx6rwCDNsMHZ2b1YUxOYGB4NimCGLIGxkkCVbIzbNkaGBMaHbQyLERy0zvF6OOXvCRT3l5A0pZE75uyIVzCMjdSAWALGCFYHPvMyctFLW5R8lGdlv4jH3ZkF9uyaAULdBYgM2xitEdaM1Ds4Rd5osA++2ug4RsYmMvX/jvwbu116OExWZAJkmuTxrzEyNhEY6d3UH1/qxF2ffuAr7+FXgeX1//tVYHOOCvqKDlsyOMuwUZYSZSlhs42aZWHRFTjrjA3GAG4kzxLOuh9gOkKQNuWuzCIi4dMYZy85m3lxvewyiDOGZNgW0NK6wwdNZCKL1Sph3Tqg1awWWuxOF6HM5MTx0sNw4KtmWx0jTPMSHnIWvD+0+Vs9uT7DHqAi/cr8KrBHd0xGOuUJEkGttHERMizBKEuJhYaFo9ZauOzlS2DFhVkiq/b9NJtyV8VAlnbJWqxQLtAy6foCFpyM0ZiLrkJJCDw660bmy/p+aioDz9lYRdqsiUG1MQkboT9//MGg52alFC4+wTIMA+/N9RlXf0YqAusmqYAHyKhAe3bNwGlSx4y0dnRZYL4hMN/U2PRcxhXvYmw4UAAtKhRpJjIEsGeXqQJbbLAXAzAYSO+h1cJyZex3zAlOIoJwfWXufqHxKn0ugTVAKS1SylLg4UclnHoTlu0VYAQT2Iwn6DsYCrnrxvDYA7v6muCSNnDixu8/6eX9cLvjckj1aT71TQB/OBDCi0udXlyfvgeoNup5gHJWgfk11zseLAVBvriebNvA8JTCoeMWjnnJGF58/CxIisL9QH1i27GzbQrP1xn371Aoy3JqajxrAeJSB650DypP1u/2eS6QEIxtM4zd09rolm6o8sgzhKvVBTRbAijVAYieo8FZ+TcPbf4Wbn9sNmg8BZj+oX7tbdMFfn5HCydchIFLnR0zVpD3I8sUGL9Znp9AijaBo4t6gASAJeC8VzRx3ismQ74aHfHdrJ0UsIcdQMwCSx5zEsUHTArbV39mcOj6aTy6YxJP71noSIvZJ25QCiK9nEk55A2cbEdxdd4bZB7DlsSuRReb7yZcsNG0QwxSIprAflMChx3o4pEn25Vh/USD09SQL/3vT0YCQj4nXg7VK8v1ORZqcxhXf+Lg76UTdMRb5TfYFcmslRWgG96USdFbijVJwF1k3PfjBaz3kmrv+/EC6i3GumErUwUyQ7PzpNRo6JCkpmA4Kg16QMbgD8c1KRE/vU0AKnmu1MkHDWFhoYoyTEptQy30XRkWV0N+eveeSOTXIpHYeGoQnanTXJ9Zxm8a+Ns5QD0QopfCzA3z945To68UZt+O++4tiPQDenTWhSTAcYFVMLlGJnbVymozRyBolhGqK7Yw0esP2YR7trVQn+ZIs9VwP3nbAppgDKOG+Rb1NDa1m/Hrlx/66k94YrlPCD54+yG8NNdn2PjNA/64B6iXMsjwzN/4KfoicpNsV582/YD8jhAAsPXRVkcEuNcsUB+HRbDb/plsv+OgPEFFg1YOFGxIPLZjCFsemQCVowTATWDTYTM4eE3T2AEAFhfdviVAXA3ZOHZsxPcfHjjR8iST+9h0oXygPK7PLOPXWUoHv/9cJWlKElfLLLCA81uAagIf+0oFgEmpPuU4xua7Cb/cXUZZiEiay3JgK49RLMLU0MuUmG6Hr8N1iwco9vpGyigBaG/K+EuPtbCwUB3gJrXVkJvv3R3hxL76k8RxB+36zFvwnlYEUxsVsHuoAluuw1UM4XWi//xnbPxq24LpBB2a9+Bqkcv/7/b4TnGsdvYFlfE4gOwqNvyomX9KECQoMsAgqXtDnmCm4wLDlsC/3utC19tRw0ANcozHolpdGFhtcHja4kR1TQBGPypqJUTe9ja5L8mT5voEsgve06WJ3wdo3xOA1ua0xgj1ecb//EwZN92zC8/ZWA0KagDg3nvqGLZELv3fImRii9gKcBjGZlZD5zgRrJoKzVpJ4N7tNn56zzjEULuEUQjjidiwQeAFBwvM1vvvKBGetnjD5pmg6stvDJuVO9KP7RHv9ZlW8J632W67D9C+OZgNx2cNiKo5b7iR8f7/I4JucOF+QJvvJjz4RBW10uopDBZxqgifeSeDhaUAsdVzaLvpCtz8s6WIGmS+Z+YFv+S3gCZryKEooJi50BmWIjMLz3QU+ZRCbo9mSA77rc6L3o+ZI9z/m9+7L5JuUbGK5f2EVTHfA8R+q/NlOrUGlG4X0PtDTKwxAg0Bt24ex4WvmcGnrt6D6b0ODjloMlB9TC9QwtZHKmh2GUGbhZE8ONMp3D4N1wMPhCm4EapyOVkN0poigRDHBYZKCrfetoj6bgvVKgVRYX9c0u+dSbj2+iYe2YmgV2cvA6194/fvv/kQDh47AIAbVX9kp64dBmgv9/V1/+0P3owt2xjHbuiMN+RRf3zwRzpBAxDLFNL01VEKdF9vHZrAdq8T3Ff/YRa3PGSK2y84ZQKTIzYOHbcC1efQ9dOYrwO33lbHkD3cof6keYDiNoBahmbMVra1LME5LXViC+yNqwn/PTHEnZIWMWxJPLajhh/+rIELzgfUnGneSgQoB7DHgIsv0rjiE8DMTgPiXo+rP3IZ7nhkO047eL9U9UcpiiTC+a3O+7nvX77trztqDfKoP3EDvOlyUCtQn11eA2C+zkEm555dM9j6SAV3b9mBLY9JPD73FADTCW7TRsJzNlaxn6sj4N9/f8KNPwAe21HDfjXCoqsSs0C7c3+3q5aRpuun/v7wqf/M2RdQxTqFhaZDphkzPgGEJYC/IE2tcewGB1/5lKkcErGckoUFxmv/q41dS01MlIaxiDoarsJiy0EzlDZdtqOAETL672d2U1DqZ9sc5MTXbBsVC4ERnJQJumgzpvc6mK8zZpbmgiL4iGerzHCaFMQV/M84DgXJdmO2xHPXjGNNxUocpp3ledrbZOx1FeZchdnZvZhzVMczpM0qK3rsmLEw5zYBIKIyhtsfAsBrLlwbaYMItCXUZe80Nl7ZUy/DLlBfAsQJICwBwqAv4g7lLgRgFb0AFZAI7a5fKlEKxNUg3xje8kQZt91fwRmntKeQ+FKgtpbw6kscfPBTVQALWHAbmJ5mr8h6EUWmRvquT1/9KaM9t9bVDEtQhxRoOsDSosbsvAHdYl1kDslLA6Bv/A4njJDt5m4N4hItynyOHTPF9SIf6J1NgcyajY0dkPidC06ZSAR/bZxw6x3j2PJEAxNDSFV/kri/9LCnC3R+7gb4vpPhGLKQVDDcW4JIFUlQwj9eO4MzTqLOXjOLppf9169xsWsJsGQJk5Mtw/33do5C9Ud7+lMOQ/wlyP0ZFiOw2U7sthwnAkuQKVUcqpnG+rVkzpsa8yi3yw+HLQkpGSVPr84TZ2iFltEqcfAcjifxwgTXrdND0rEeEntds45JM4KT1vWgIYHfP1t2cH2/D+g/XjsDi4YKY6YXbD7rOsMlxQRGKsA/bx3CrXdkS4ErP1XBeLUBFy2j8nibUrY1SuwktmqJd0EYG6qhXBawbAVAGLGrEBjCYSIICNGVsEh7NbT1zP72SYcZcWRh2M7v/Wmp9HlnALCmJjDnqIjKldSrKM9IV59RjEzExz3ZHf6WxYUS3vGWSbzshcB83YC/UgIYBLtmvEP/vLWBkcrqyP1ZVgLQsfZ3mim1AW5cDfJTIsLHP147gzNOoY6JJnoeOP8c4Mf/0sKt97uoDg+jyS4sCQh3AVZpGD4qSyn3H/Z80SVLokoWpJZASB1zE4ggPIhudFig0hJoWKOJfWnSikwqloAAGfDbvYHeP0osMWwRMGyeoVKKd1tuz0TwJ28CgKOGox8cAhZbydKnFVI/wmAhbWNx0cXpx0i87IXmZ2snhQlGibae/o/XzpgbxNJfuqk/YQwtRzpE8B5HTP0uJ7RMyjdRAdmRujD4k1SguDEcJgDbAvY2gA++fQkXnE+BRyhItBoCtj+p8cp3hAxpTw3wn6McC2iVy+F6ZBvCbsFmU/tq+c9gRw33sEs0TASutxOuArSlIFwJbanEFIpoJ7K2OhXm/iXZHfDx2IRSBFczXGVKS8ONoNj1nApwOobeAYBD5ufaKXmgbH+uGTMDmiFMxDs6fOPjhP33J7hNguVLaQXIMRMU+4tPDHVw/zwEEFaB8hGBzO0X6iIBKKuXWMoNVVcJEH4hnxiEr3crwJbJBHLt9QLn/TaDpBG6PodRi8CGjQLveC3jg58awoETjEXUMYxarHW3Cr2s8sBtnkWyDYvMwA5XEyzBcBxDBH78Ik0StP/vLaNt/i8tzhyVlLbGRcEfJihLAJafP+Nfp2TewYYdjJgq24Drgc7SZutdy4VSFixIuF5fGgrFOBwlMZwAjycXCH/xJ0vYsNEwJ7+uWHuxA10Hrr3ed3mLjmYIjmpnYipvX5L0/mzwy9xA32eNsZIs+DwGjuO2PULf/hFD1KIjfIQwi3zebxNOO3wJs3XZAf4IUKwo+M3fDQiUBwofHD5gXPZO1QaWqzng/vG8/LjLtGxR5OznaLocAX/YJonPCe60d7IcDhbK/lBIb238tUo7ZusSpx2+hPPPJuh6tF6AFSBqwLd/xNjyRBm1Ur68nzzgx+rtDCd70tGUh2hNDhwlk4nABj5xVRXbt2mIssk7CbdOEWXgincxxmvZm+Z6KoHLXT4XI4KwPzpcvBQnAqWoA5Rx0PYC+CTgx+8TfpaAUDls5Ha7FyJr469V2jFeU7jiXQyyo3UIrAFRZmzfpvGJq6qo2cmGr6MktKeCKVY9pkPLlSYAGqgUiDyEpwol5YfbFvDMksbHPydBFYrkeoRVoUtf3cDOvZS42GlE0AxtjtLUExGkEUIYpHEw5zm7XTPp/lngdzUF7xV+1yzwJzGlnXsJl766gQ0bhZnsKWId4CqEj39O4plQY+MkA1iw3RdmBoVVQRDIe3od3hNvIGAFZ14/r4x18IIqpbpF/+m2Mm64kSFHjZEV9gqpOeCC8wmvOVMlEkGSJIgDIC8RxFWiLLUoCbQolLWa/P0k4Luq/XxJ4E96x6abvTZJ4H/NmarDKWGe1ZsIfyPjn24rp7s9Y3ssSeb2+WdjrI3NIpgWxehK5KOyHLkaligm/ioW8JHPDmH7Ng053E6XDtsDr7/cwamHtDqIIM7J+iGCuDQoQghFz7zAT0oc6xf84TWbrUvs3Es49ZAWXn+506H3aw3IYWD7No2PfHYIFauYGmzlQWEmpigFozmU9zXDR7wPhRtdJP80UnwQ6xrBiDZT0gxYCdXWmgVkLD1C67Zb9LF7gXPP4eCmfv0qtJmP9eLTNbZt03jtpTU8s3sRjz1RwsiQC0fJyHVdHTUYlUawEcwUeLO093e/4EPKaBMRQeZdNLdB4f/beMX6M+RczcG1wsD3/+1yNAXYcdrMIS/4Gw4yGcYFpyuMjDv4n/9DY6hKgNtuj8LsKdIMvOsKC4/slhgqpev+nSqIgKvzqD+iY3ZFMgEUW286cupcLgZ/nUoQHYUksYzQeFDMlwIdqhCS3aK2BcwsAW//zwqX/7kDJ+R+CyfMkQZQA+q7GX/5IeDOh6pYO9aCo2THdSt23FUZ7mkff15O9azEnTzdqhvjFWduF++Bq7JThSOqWiy9uFfwz9Yl3v6mBVxwPoH3enZnrIOfo0yW7mc/YuMT/yQT833SwO/vfVcCiHH/KAFQhpayDBLAUBh7OhQFvB9JvVh6lAJpkkAKYMgGfvKgwPOPrGHjYUtQSxRwXl8SEAFqCahUCS86FXjwfgePbh9CpcTeddsFdK4WsELuS6Xb0oCZEqVBuAQwLhHiUiEuHcLvHj6TAB//vc/t0zh+EtdnD0xN17xXFPwyVEgo4CiRCH5nzhtwEes8oRRgjTFu/fkErrxKY2woOpAwC/z9cf+2HeoV5gaYLGwuHzX1+1ykwNjcVKdW43Q8Qg4pgNT5s8lSwLhHBa7+dB0bniOCXKHU1hzzpkzv4UdLkdm2UUmgEgJX8SknnCgNsnztfbr/UwvDO+ySFHUnieu3wR/l5OHj0lc3Eo3dyNpWge2/0njVW2uoOzrYmzzcP6yKFuP+6a5LTvhNN5VI9FZ1LwpfzJ/rFH/Boll/juupQg3C264YQn06Ol0mnj2qGkBtknDeeWOZGx4HRBJw4gZyGHSOk+xvDzxHPZ5JwI+rO4ME/2xd4j+9QLc5v0yuBSbL9Px52xVDmGlQKviLBL98bMgMT6IoiMm+4wB99wvyKFjBTSQCxSqVCNI4h+MCExXG1u2Ev/wQAJHctIXZhOWdOvDtb88leIc6gREHR9Pt9BL5ZxYhdAs+FSJ6Jxv48WdKeu6094uvQZM1Hp11U8HfHrBn7Kut2wkTFU4Ff9oeMsuIFzAM/qD0ka2B9f/pSwIkd45emcp+0jLZGG4QNlQF/uDiiVSnLJGZTmLZwJXv1Dj9yCXsnLU6AJBXGiRJhDghpBFDP2cc9HHgd3vONK4ff++dsxZOP3IJV75Tw7LTJ+H6d/yDiyewoSoCCZBn75bj6EX1CT73vKnzOdm7U6z5UJJtkNR4V1JYRdERL1Ba0UzJD7ULBdsCFpsSExU2NsBGAZ7P7lrsdzBwGsAXP2vjmn+1E1Mn7IT9SrINkuyDNM9RmhcpTzpGot885XfNFA6cRMyOSs7vueSlDl5/uWMabXVptc4aoFHj+3/VW2uYaRCGywqO2wZ+i7NVH3/vdSgbVHE2fvoFfNxbFBAAeur8pjIJJNKCjhjKG5JMXkJPgvczkQhKodTkRRcYLit88+8WTTg+JqrDtkB4A82MAuMeveFGxpe/XsFsXXYQQhEiyCKEPASRa4W79MxsZujdecDvr4Fv9KIeWqsua+qnPW/fpnHhW4ax2JQYttou2yQCSFJ3fU2ISQQYCavJ3To995YXRHEC6IUIVMFOvBydPJ9ABGlSYNgC5lvA6JAPfoKaowj4fa8PBMAOwG4sU9HrcSNGGdu3Mf7qoxbu2lbpWxrkJYZBHc0uxmYRrn/Cxgb+7L+72LCRoOepHViM9fn0E990M7qmhgjMel74lmHML0mMlgyjymP4hsHfex6Q7DlXSAwqC7Rn/U115xAlAmablAl+pQAxCtx65zje+S7GwgJDVKN5Q36PITVH2HCgwMf/WuPtb1oIwNANMElGZJL+3Q2gvYK+27XTni+J6wPA29+0gI//tRlMouaoYwaAUsbVubDAeOe7GLfeOQ6RmItF2LCR8M2/W8TokMJskwKpnQf8+xKDdPTUBVys8S33JRnSSiRF2ggloVB3CeNlxjev2psKfp8LveqtNexcEDh2g4NPfnip/XkRtZS19jhZzXzv45+TuH3rUG5pkFcqFJUSRYkniyDTuP7Jxy/hHW9U2LCRgDq11yK0xUq31/RtVwzh3u029qtqz+7K3oML3zSC2SahZjGaKYaw1qKHLFA50ExQAhkCKN79mftSjZKIIIkAyhKotwTGK05u8C80CdUyY6Zh3HMfeG8JZ5w+A10nUz8QW3elTCIXANzwfcY3v2njiWdKhQmhF2Lo9cgCfRbwD1rTwoUXOrjgdz0v0mKnq1N7kSZRMxHe936gFaylv7a5iaBho1bSaKp8BNBd9ZEDBX8gAQZPAIMhgqbSmCgLfOtzs9iwkeDMUQSEcfD7nggoibLFaLqERRd48zktvOlPHZCdvulEAI2Y/KEf/gx9EcJyEEM30OcB/steaDpq8F7PFkphBuwAV/2tjc/8oIRhC8FaQqqYB66TCExukNmTl79xHDNNnTAMYznA3yMBHDP1B9zbDIAuTU5TCCBNBYoTQVMRRkuMGz9fHPztNVMok8DuRcKZRyzhPf8j3dgLdF4boOFOQgBMJZQt20Cze1Q/04gjD8izgO8/m6/jdwB/0cxbiDOAuHPgQ//Lwi0PDWHtMKPJumNNixDB+ZeNY75FGBIETTpV9elGCNSVAERPAbI+CKB3YhCQHTlCYQJwlMBYWefi/Be+ZRj1hRJqFRUpYI8TgS++/QQvNE2aRBIYtO4khJ/eZnKJwq5T/5kc1Tsx9HqE7+kTgP9shx/awotO0x3ATxp0p5RJI0fZuIc/cVU1WKsO8IfaxdQbErVqK9UpkUQEZcnpBMAWdAwngwR9LgLojwiKEUIaEVgELGrGFz9COOP0mWzwv2kE9YZEtQwordJTkT0iaLoEVwFnnrIYMQKV6kIIZdNfa/t2jW9fV8ZP7+OIVOhHGvRDAGGPzkFrWnjRMYTzXtE00x8tM14qE/gy6gS4ZfMwLOmpPCngb8c3JBaaQK2iUu0zRwF2zSTMvfyN45hvSpQEd+Y4xcC/XMBPnBYzWAIoSAQJ6pBFwJIGzjisjk98xEFtlAJOHQb/RW8aw96G6UKW5k+LEIKXWVomERh1F18ygje9fKcZyLEQmqGboB4QAVQBYDPqu4Etj0zg3ofLuPcnu/HUrB1xow6aKOJg9+9xwLiDY1+8Fsce3sSmw2ZQWwvAITP1MVwsFDdyYdybegm46lv74dpr9gZr0vS7DoRrqVV67/RGCxipMK6/aq6DCHwpcMONwPs+PpGa2RpWe5YT/LkIYDVJgeMPaODv/6aB2ijBaUSNq7mmQK2k2+3WCxJB0yXUGxInHLxoPCPnemH3BW+4c0p6NXNIKkiGrhN27DZ98nc8WMJDT7fwxM4Kds/J1I4K6NJyJOlYO6Zw0H4NHLF/KRg4t36tgKgxoCjg9kTpz04AyBuzdsN3jcfrrseHUauoNtcvAH5/7eutqMqq5kxSjA/+P/vYOCyIVcf9fQJwKcHE5mWMCKNLzQAAVCQw74aIYC06wN/SCrbX7y+NCBIrs0KEsOD1yzzzlEWcd94Yzjhp1qzxkmcUJ6gP4ckpUhr9GV6vUV4kLCww5utmIiIA7HiwhEdnzTvO7JSYW5IdhnDDkRgbUpjYz/zcHzABmG7LozVCtUqgYb81m2fHqOho0yQ1TkqY7oQauPWOcXz723O4ZbPx/Qa6fgz4mQTggd/vKFcSsoMIAATgLxElD71ma8WCYJTsy1R07NTLfyEgTtRQOi2ljAecJ5Q27bv9TR0hgpcctoDXXFbDn1+psKchMVrScFzRUVhDxJ0pjKwgRXp36rLXyS1OCKcdPQt7jMGLlMlZA6CxWWQhABZe6oAwUgKKAsHoLALNlCyxcolgD4cYXei77JgCO+2NQxKUnqwWkVTDDGeOcNv9ncA3gTdKT1fWqjNXxauSixey2JaRBDWbceMXZrD5bsKffWwcQ973FXR4Ki8Ui2WP+KbnD7EWkEJD30nHTv3BFgF5QhYB7EsisEigoX3VSGdWWHUjgqxcozAhtBg4+eAmzj3fdyHCAHEpm+N2SIhQ4b5fPUpdmB677c8ym78Tct6PQ9xeGlvlhz8DvnujjdsfL6NE+YBvkvDygz+8/nVXYLzsouFYcNmAfnWBP0wA6i46durl/yBhXeTCUZSYn9kPERRXjdKIII99ES6x7EUaxAmh4Ugcur6JTacCZ71wCC96/mxE52Y3amxSjjhMt3Gmea8RMc6tqE3y03vGcfPPlrDl34BHd5RRsVVX4Ofh+kkljEgp4/QB3z/4ixNAt9RoBisLtlRwr7cA3APgouVx1sm+7AOfe7RBI0Ckc5bbecsQJgIyG5wlDXyAVMuMatnFzlkL3/oe8P9+4OCw9RZedAzhmJdUjddlkoya4unjvuoR5tpxUBfpkuK/d1yaCNH2SEER6tOMLVsncN+PF/DT+xiP7HCw6FoYtoCpmpsL+N24fv5nFrDIPHMc/Psq4TLjuIeeP3Xh+QS6gYOt65XzcwEK1RltLjolQTaX1KlSIJAE0dlNnYU5xGDoxK4CpVCjWD+1okTAwetcHHywCTidchxj7aQw+rvdNlKDGR0qCuY8EoCovfdkR6/rLAK7p43n6ae3CTz+eAmP77LQYgSpC/7RSuj25r9rtDS1Dfg4I0krYI97ZbLeLYnzx9voFKsypH4kAROIGHwBPX/iFcdCqDs8X0afqs++IoJOQoh3m4gQAqVUqGUQQhIxuApwlI2hkoMDpwxBhMeDbjpsBgBQGw/dxO6yRqFpLf70xy2PTGDPrpnAm/T44yU8ucfCUsuGLZ0geJUF+q7Aj4E/zvU7wS9yq3b7Avw5VKEmtDyJTpx8ld2ixl0S1tHGEIZ4thBBUWkwKEKIE0OYIBqOcXFaEthv3Kgfh2xoQA6Zax3yvHWZ7/PYA7sMaJY0HtteAWBqdePXLsfmELQy+noOFvj5uf4qBb8WkELBvb/ElRMIAJ4/deEXLJRe76DpUoafYtBEkNRfaMWJIIMQwnZCt6ZLpYSe+i1XgqEjvvRuCW/h+IAlzX3Trp2ng1+8CCUN+PsK/MUIoH/Oz2DXRtly0friPXu++QbLPJT4VwK9nrrcIa1IOflB4yYFh34efXGCBkOAoL3/cuT/igUk6dRpk743JLpBbWGmNaChI70/I4Tgb7xXtxwmBB9A1CWLNQmQPnDDRTDVslvYk9YN7HlKD4sCP9o3WedWefw9UiwS99Lfd/8nxbDTfxsU46wjCIh/DUYkWSRvaim3LoSsZRnDxesuk3o4UoKE8JdGeP/VsZ9SsKHMMlBRkjakkxD87RNe5ZOOeorCwPaAICh8PY7kq3RL5y7CpbECE3l8cIuU4SVx8GttoK8Lcv2wisXc9v2E9xABw0uTBWkjpMSg+gAxQUhHu/WSlDeZnKjKxfIXz1yzg4T+sYDF7Rksy3lQX/kemilVJUnbIB3a4HBKLie4+cI9Of3f+6cOnavlCD9T5/Mm9x+Nv3d4XXTBGEbcvugth4dWoH8QawGLSegf/+KZa3ZUKxdLcbI0PJPB11NOL3X+Hiy06oigGyGkEUMScHSMIFaCKNLu2QHoDNBnAX/1gZ8wSEx67s/rAeBkSe0g/Qnjr1irpb6XINZ66gX10hyruFHMfWWYBlMoO5pyCeP9oHzbklSTnKb3C2ob674gpxyqUV71KQ8hBUQYeg7N2Z9NK0vUXYJx/lomNZbKflaxzEyyEPjZe4/dQolj75q9bje83B8+af3ZlveDr0lYRBCK0P2P8Fqk+3+yXyTp7Pa78EImnW2O2DnOydsk9s4uZKW1ALPoyjGDYW1MALdBxwnqB4e4cxr3zuLo3a6b9Bzdnp1Z5AO/t27htQyfUYmXvj+Dw0Csm0MKBjPQqqTJJPvaXbPX7T5p/dkWfGQ8Z/8nvfGu8gsaummePh+7KvYw8VfMJi/KWBqKuSa7cs1El1xyKN8/0wCVZTOkcd80IOchnDz3ynq+tHdK5dGcv2437z4NChf5mW6Hn1to6KaE/AIA8jBvgu0P7HiGz6xeIm+bu3bXfsPPO1zCPoFNCYUYbBYe9elJSidAv4FefAhHIhcK1Kb2SYmxhdCWEGdytGBUaJeTvOEZRX/HsZUwIE/nlgbs7d/FdXidcE2wyNwjzWZ9EQI1Bj6JlwbcqZwAQEtYUsO9+q49133+zOol8p9+dYuOPx0bUuEPa+hQUu6gDTtalkmuhaVBjMvplIzLPFw0jQOncfB8c3CzJQhySq/4eySqPRlqYhrXX54x1MuCNTazirTL4A/HuWrgqH7cuZfPrF4i/23uut1rK0fvZ5F1KgdtkroLuU4Bhi5CD7l1vuT7cKY65uuhZkgd57ouE6dKhDTJkC4luum3ec9OYES5O2Vy+kSOzyKnru0TUx61Q/S1n93VJNHj2hnu72r1mXum/+GrZ1YvkbcsXKPTSI6qlYvpkCEek0LcD2CdZ/2Lfryvxb1IPNA65HB+T4HBBJl8jFZPGCAV+LqAXl/ctTk4Dj9YtTm6BJ602qW0PvqxJZpbaFwb0fzib8AnS6J7Zq6bAfS7hSkC1OnGSgIFDUSno+C3+U6Ry7UYpDWkDgKP9i7yz9UO/rRnSnuHrPdnlrnAn8/4bY+yGwT4KadfKSSptMGwfvc9M9fNeDEv7orOauViCYAPq/L/k7DOVnBD1WKcybMpkYdzT/EEKigJinB4IpVIOPFrdM75VauGIJLVnfjcLe46RpShC81qKzqNkXsCf3z+bzLO0r7DYCVhSQX3pkcW6D8BoIXGtSovexYA9PFTr9hPQG71VCFuS4xeiGDlCKEIMeQJToWvlT74evkIIw/QkwCfVzIuB+gHBfxewO+pPgRgl4Y6fuue63b6mM6rxOkzq5fIrXuu28ngP/Y6aWrjP6QUg4diME8ymLoZzyLFYBaBizN+ZovobDUnHJzqLu6FZxSmeWNkx8k8mDPp2mnep6x3zfPeedctDPLkfRF9GLNxYomzwKTvBNdlgLSX8vDHW/dct/PM6iUyzVBMlXueV8i6be6aR9YNP48k5Fkaym2rQpThk+/Hd0td/P39eYfDcYO0jSzGuZPjAcun9uT1tKT78RlpwKe+OXy2p4gKx5TCWkEWBkLS2pWQtoL7/q17rv3SmdVLrFsWrlE9m9ie20htmrr4cwR5mUcEVje1Jo9isVzd5zDIBl4583eIGFhR/T8nmHpK0Os1jVssW3woh9oDBrsC0mKoz2/Zc+0bfez2G3mgM6uX0C0L1+gTpi65XkBcyFAtM3dxXxLBChNCAWIYBIFwP5mlPX93XwB/MOAHuEWQJQ39zbv2XHPRmdVLxC0L13A3kOVaqWrlYgEAhwzxmE3WD0A4WUOHJAH3AfHBdpzonzhyEkgKoImXd34yp5WH5gJ9PwU6Ypmi/tT3bw3nFxYYtzvsnvPYEs0BwELjWj2Qt/IvdM/MdTMOu+cAuE5AWGwaf3C2nzevDt3vZ5CRQdoLJ+w0ODsAFz89gC7nmXXvnt5jWdZwMHtK3b/LDHYEhAXgOofdc0wMKx/4C1sl1crFwr/wpqlXfo5AlzFYmR0gsTLq0L6wHQbYCHjZj0GUYYoVyPXqV+1hDRATSDL481v2fOONcYwuS/aRrw4tNK7VJ0696koA7/Os79zBsuUnAh7APTR+vQ6xAlV8KwN+BiuC8Cn9fXfuufr9YVyuRPodVSsX00LjWn3i5KvOAeHvAezPYL/VOmVV83NX8KaFPDghTZpjoZJ42IQzQipJv+eEZDvdBUh6FYE67VnT3o26rA8l/C7p75Rz36ggGCMYYtMMkiwAT4Px2junr/6Bx/W5F/WgL6/1SevPtu7YcZO7aeqSDQTxJQDntCmURJZlNlgPES/z7wfhsVrpgwbwGRogfPoydpnBOtS8+QcM/bote67Z7mNwpZLzkRYnAIATJ1/1OgAfAGFDmxAg0nuOrrRdwKvADtnXoF85VWYA4Gc2yZheTxxsB/DeO6ev/lIce/uMAEIqERYa1/KmqVeuI9BfAHgTgJLvpiKwTMuOWVlCGDS352cJ6AclFVYC+MwMUqGAawvAVQz+4JY939jlqd8DWfyBBu7D4ujEyVcdC8I7AbzaJ4TQDCPR272XA5icrXUm/pu7hu6796jXhZLNwtfNun/ed1g+bt8zrLhtwASqTgvA18H4P3dOX31vHGP7oj4ROSPHIqQWHQvCawD8MYD9EPUnsjdQqICjn5eJaIoRF6eYfpxiAlKXu+X9DqW4AmjZQErLBSl/xIf2vhT23+4E8FUw/q8P/FAlF+/LAl0UcZeeLIl8Qjh+6hX7SVi/C8YFAH4LhJFOsRc0JPKbdYqVV1M496co0ue02GJyHxvRyd2LpLEtFyfPHknkI977ZOfoQcZeAP8Cwg0K7ve9FGacWb1E3q6Yi7o39zkBhAnheePTIiy2Tpx81YEAXgbCiwGcAuBwABUMuORy3+v2vIq2iVbBZyNHA8DDADaD8RMAP7xz+uonw+r0A7OTermAv3INGduEQM8bn5a1vVMcttzPrF4i58vieSA8F+DTADoSjIMZLEE4vtvcspUB9rPNBdrP9g4W/AxWYGwlkALhcYD/HaDbwPjlaFM/EMdCfWQPPTA7qTy//rIf/x+LSj95B5bCQAAAAABJRU5ErkJggg==', 'base64'),
  '/icon-512.png': Buffer.from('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', 'base64'),
  '/icon-maskable-512.png': Buffer.from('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', 'base64'),
};
const PWA_MANIFEST = JSON.stringify({
  id: '/',
  name: 'WorldBullet',
  short_name: 'WorldBullet',
  description: 'Battle royale 3D feito no Amapá: pule, ache armas e seja o último em pé!',
  start_url: '/?app=1',
  scope: '/',
  display: 'fullscreen',
  display_override: ['fullscreen', 'standalone'],
  orientation: 'landscape',
  background_color: '#0b1020',
  theme_color: '#0b1020',
  lang: 'pt-BR',
  dir: 'ltr',
  categories: ['games'],
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
});
// service worker: só cuida de abrir o jogo; sem internet mostra um aviso bonitinho (o online passa direto)
const PWA_SW = `const OFF = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WorldBullet</title><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;flex-direction:column;background:#0b1020;color:#fff;font:600 16px system-ui,sans-serif;text-align:center"><div style="font:900 italic 34px system-ui">WORLD<span style=color:#ffc93a>BULLET</span></div><p>Sem internet agora.<br>Conecte e toque em tentar de novo.</p><button onclick="location.reload()" style="padding:12px 26px;border:0;border-radius:10px;background:#ffc93a;font:900 16px system-ui">TENTAR DE NOVO</button></body></html>';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFF, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
// v254: notificações
self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch (x) {
    d = { t: 'WorldBullet', b: e.data ? e.data.text() : '' };
  }
  e.waitUntil(self.registration.showNotification(d.t || 'WorldBullet', { body: d.b || '', icon: '/icon-192.png', badge: '/icon-192.png', tag: d.tag || 'wb', renotify: true, vibrate: [80, 40, 80], data: { u: d.u || '/?app=1' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const u = (e.notification.data && e.notification.data.u) || '/?app=1';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((L) => {
      for (const c of L) if ('focus' in c) return c.focus();
      return self.clients.openWindow(u);
    }),
  );
});`;
// liga o APK ao site (sem isso o app mostra a barra de endereço lá em cima).
// No Render: TWA_PACOTE = nome do pacote (ex.: com.worldbullet.app) e TWA_SHA256 = a impressão digital do PWABuilder
function pwaLinks() {
  const pk = envLimpo('TWA_PACOTE'),
    fp = envLimpo('TWA_SHA256')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  return JSON.stringify(pk && fp.length ? [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: pk, sha256_cert_fingerprints: fp } }] : []);
}
function pwaRota(res, url) {
  if (PWA_BIN[url]) {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
    res.end(PWA_BIN[url]);
    return true;
  }
  if (url === '/favicon.ico') {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
    res.end(PWA_BIN['/icon-192.png']);
    return true;
  }
  if (url === '/manifest.webmanifest') {
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(PWA_MANIFEST);
    return true;
  }
  if (url === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(PWA_SW);
    return true;
  }
  if (url === '/.well-known/assetlinks.json') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' });
    res.end(pwaLinks());
    return true;
  }
  return false;
}
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/' || url === '/index.html') {
    if (req.method === 'HEAD' || ROBO_PING.test(req.headers['user-agent'] || '')) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : 'ok');
    }
    const manda = () => {
    // quem já baixou e o jogo não mudou: não baixa de novo
    if (req.headers['if-none-match'] === gameTag) {
      res.writeHead(304, { ETag: gameTag });
      return res.end();
    }
    const ae = req.headers['accept-encoding'] || '',
      br = gameBr && /\bbr\b/.test(ae),
      gz = !br && /\bgzip\b/.test(ae);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: gameTag, Vary: 'Accept-Encoding', ...(br ? { 'Content-Encoding': 'br' } : gz ? { 'Content-Encoding': 'gzip' } : {}) });
    return res.end(br ? gameBr : gz ? gameGz : gameHtml);
    };
    if (cdnEspera) return void Promise.race([cdnEspera, new Promise((ok) => setTimeout(ok, 8000))]).then(manda, manda);
    return manda();
  }
  {
    const md = /^\/((?:dados|jogo)-[0-9a-f]{8}\.js)$/.exec(url);
    if (md) {
      const d = dadosArq(md[1]);
      if (!d) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('arquivo de dados não encontrado: suba o ' + md[1] + ' junto do index.html');
      }
      const ae = req.headers['accept-encoding'] || '',
        br = d.br && /\bbr\b/.test(ae),
        gz = !br && /\bgzip\b/.test(ae);
      if (req.headers['if-none-match'] === d.tag) {
        res.writeHead(304, { ETag: d.tag, 'Cache-Control': 'public, max-age=31536000, immutable' });
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable', ETag: d.tag, Vary: 'Accept-Encoding', ...(br ? { 'Content-Encoding': 'br' } : gz ? { 'Content-Encoding': 'gzip' } : {}) });
      return res.end(br ? d.br : gz ? d.gz : d.raw);
    }
  }
  if (pwaRota(res, url)) return; // v196: ícones, manifesto e service worker do app
  if (url.startsWith('/api/')) return apiHttp(req, res, url);
  if (url.startsWith('/mp/webhook')) return mpWebhook(req, res, url);
  if (url === '/ping' || url === '/acordar') {
    // despertador (cron-job.org): mantém o servidor e o banco acordados
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    if (DB.nome === 'supabase') sbReq('GET', '?select=uid&limit=1').catch(() => {});
    return res.end('ok');
  }
  if (url === '/email/sair') return emailSair(req, res); // v248
  if (url === '/privacidade' || url === '/privacidade/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(paginaPrivacidade());
  }
  if (url === '/status') {
    return testaBanco().then((d) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ ok: true, servidor: 'v339', arquivosPesados: CDN_MSG, jogadores: clients.size, salas: roomCount(), contas: DB.nome, banco: d.msg, enderecoBanco: SB_URL || null, admin: ADMIN || null, email: MAIL_OK ? 'ligado (' + EMAIL_DE + ')' : 'desligado: ' + [BREVO_KEY ? '' : 'falta a BREVO_KEY', EMAIL_DE ? '' : 'falta o EMAIL_DE (um e-mail válido)'].filter(Boolean).join(' e '), variaveisEmail: Object.keys(process.env).filter((k) => /brevo|email|sendin/i.test(k)), loja: MP_OK ? 'ligada (Mercado Pago)' : 'fechada (sem MP_TOKEN)', lojaPlay: GP_OK ? 'ligada (' + GP_SA.email.replace(/@.*/, '@…') + ')' : 'desligada (sem GP_CONTA)', playUltimoErro: GP_ERRO, pagamentoUltimoErro: PAG_ERRO, enviadoMB: +(sentBytes / 1e6).toFixed(1) }, null, 1));
    });
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Não encontrado');
});

// ---------------- WebSocket (feito à mão, sem biblioteca) ----------------
const clients = new Map(); // id -> cliente
let nextId = 1;
const okCode = (s) => typeof s === 'string' && /^[A-Z0-9]{3,8}$/.test(s);
function roomCount() {
  const S = new Set();
  for (const c of clients.values()) if (c.code) S.add(c.code);
  return S.size;
}

function frame(data, comp) {
  const n = data.length,
    b0 = comp ? 0xc1 : 0x81; // 0x40 = mensagem compactada
  let head;
  if (n < 126) head = Buffer.from([b0, n]);
  else if (n < 65536) {
    head = Buffer.alloc(4);
    head[0] = b0;
    head[1] = 126;
    head.writeUInt16BE(n, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = b0;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, data]);
}
// mensagem pronta para mandar: normal e compactada (feita uma vez só, mesmo indo para vários jogadores)
const TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);
function pack(obj) {
  const raw = Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj));
  let plain = null,
    def = null;
  return {
    get(c) {
      if (c.deflate && raw.length > 100) {
        if (!def) {
          let z = zlib.deflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
          if (z.length >= 4 && z.slice(-4).equals(TAIL)) z = z.slice(0, -4);
          def = frame(z, true);
        }
        return def;
      }
      return plain || (plain = frame(raw, false));
    },
  };
}
let sentBytes = 0;
function send(c, msg) {
  if (!c.alive) return;
  try {
    // se o celular do jogador estiver muito atrasado (internet ruim), pula mensagens velhas
    if (c.sock.writableLength > 512 * 1024) return;
    const b = (msg && msg.get ? msg : pack(msg)).get(c);
    sentBytes += b.length;
    c.sock.write(b);
  } catch (e) {}
}
function closeClient(c) {
  if (!c.alive) return;
  c.alive = false;
  clients.delete(c.id);
  if (c.uid && porConta.has(c.uid)) {
    porConta.get(c.uid).delete(c);
    if (!porConta.get(c.uid).size) {
      porConta.delete(c.uid);
      DB.update(c.uid, { visto: agora() }).catch(() => {}); // v141: "visto há X" fica certinho
    }
  }
  try {
    c.sock.destroy();
  } catch (e) {}
  const msg = pack({ t: 'x', id: c.id });
  for (const o of clients.values()) send(o, msg);
  broadcastCount();
}
let countT = null;
function broadcastCount() {
  if (countT) return;
  countT = setTimeout(() => {
    countT = null;
    const msg = pack({ t: 'n', n: clients.size });
    for (const o of clients.values()) send(o, msg);
  }, 500);
}
// resumo para quem está fora da sala (lista de salas abertas)
const slOk = (a) => (Array.isArray(a) && a.length <= 6 && a.every((x) => typeof x === 'number') ? a : null);
const light = (pr) => (pr ? { v: pr.v, n: pr.n, s: pr.s, u: pr.u, vf: pr.vf || 0, cr: pr.cr ? 1 : 0, sl: slOk(pr.sl), st: pr.st === 'play' || pr.st === 'dead' ? pr.st : null, q: pr.q || null, qt: pr.qt || null, qk: pr.qk || null } : null);
const lightKey = (pr) => (pr ? [pr.n, pr.s, pr.u, pr.vf, pr.cr, JSON.stringify(slOk(pr.sl)), pr.q, pr.qt, pr.qk, pr.st === 'play' || pr.st === 'dead'].join('|') : '');

// ---- v263: anti-trapaça na partida online ----
// Cada tiro que alguém diz que acertou passa por aqui antes de chegar nos outros:
// dano maior que a arma dá, tiro rápido demais ou de longe demais é jogado fora.
// Quem insiste fica sem tiro até o fim da partida e aparece na lista de suspeitos do Criador.
// v274: limite = o dano de um tiro na cabeça sem capacete (vida 200), por chumbinho na escopeta. Antes os números eram da vida 100
// e um tiro de capa de AK ou de sniper era marcado como 'dano impossível' (quem acertava muito ficava sem tiro).
const AC_ARMA = { ar1: [290, 1, 0.1], ar2: [200, 1, 0.085], ar3: [230, 1, 0.09], ar4: [215, 1, 0.088], ar5: [285, 1, 0.098], ar6: [250, 1, 0.1], ar7: [190, 1, 0.078], smg1: [90, 1, 0.055], smg2: [130, 1, 0.08], smg3: [100, 1, 0.067], smg4: [95, 1, 0.075], smg5: [110, 1, 0.06], smg6: [88, 1, 0.045], smg7: [140, 1, 0.09], pt1: [110, 1, 0.2], pt2: [135, 1, 0.15], pt3: [272, 1, 0.32], rv1: [210, 1, 0.4], rv2: [250, 1, 0.45], sg1: [42, 8, 0.8], sg2: [38, 9, 0.7], sg3: [48, 8, 0.35], sr1: [520, 1, 1.2], sr2: [1150, 1, 1.5], sr3: [330, 1, 0.45] };
const AC = { longe: 240, dps: 1700, bloq: 8, susp: [], salvaT: 0 };
// v285: feedback e bugs que os jogadores mandam de dentro do jogo (só o Criador vê)
const FB = { lista: null, salvaT: 0 };
async function fbCarrega() {
  if (FB.lista) return FB.lista;
  FB.lista = arr(await XB.c.get('feedback').catch(() => null));
  return FB.lista;
}
function fbSalva() {
  clearTimeout(FB.salvaT);
  FB.salvaT = setTimeout(() => XB.c.set('feedback', FB.lista || []).catch(() => {}), 2000);
}
function acMarca(c, motivo, pts) {
  const A = c.ac;
  A.sus += pts;
  A.mot[motivo] = (A.mot[motivo] || 0) + 1;
  if (A.bloq || A.sus < AC.bloq) return;
  A.bloq = true; // daqui até o fim da partida os tiros dele não valem
  const reg = { uid: c.uid || '', nome: (c.pr && String(c.pr.n || '').slice(0, 20)) || '?', q: Date.now(), mot: Object.keys(A.mot).map((k) => k + ' ×' + A.mot[k]).join(', '), sala: A.code || '' };
  console.warn('🚨 anti-trapaça (partida)', reg.uid, reg.nome, reg.mot);
  AC.susp.unshift(reg);
  AC.susp.length = Math.min(AC.susp.length, 200);
  clearTimeout(AC.salvaT);
  AC.salvaT = setTimeout(() => XB.c.set('suspeitos', AC.susp).catch(() => {}), 3000);
}
function acPresenca(c, pr) {
  const now = Date.now();
  let A = c.ac;
  const code = okCode(pr.s) ? pr.s : null,
    chave = code + '|' + String(pr.m || ''); // uma conferência por partida
  if (!A || A.chave !== chave) A = c.ac = { chave, code, sus: 0, mot: {}, bloq: false, hs: 0, ruim: new Set(), jan: [], p: null, lev: [] };
  const P = Array.isArray(pr.p) ? pr.p : null;
  if (P && P.length > 6 && +P[6] > 200) P[6] = 200; // ninguém tem mais de 200 de vida
  // teletransporte / velocidade impossível (no chão, sem carro, sem avião/paraquedas)
  if (P && typeof P[0] === 'number' && typeof P[2] === 'number' && pr.st === 'play') {
    const livre = (P[5] | 0) & (32 | 64 | 128 | 1024);
    if (A.p && !livre && !A.p.livre) {
      const dt = (now - A.p.t) / 1000,
        d = Math.hypot(P[0] - A.p.x, P[2] - A.p.z);
      if (d > 40 && d / dt > 30) acMarca(c, 'teletransporte', 1); // (internet travada junta pacotes, por isso a folga)
    }
    A.p = { x: P[0], z: P[2], t: now, livre };
  } else if (pr.st !== 'play') A.p = null;
  // tiros
  if (Array.isArray(pr.h)) {
    const fica = [];
    for (const h of pr.h.slice(-12)) {
      if (!Array.isArray(h)) continue;
      const seq = +h[2] || 0;
      if (seq <= A.hs) {
        if (!A.ruim.has(seq)) fica.push(h); // já foi conferido antes (a presença repete os últimos tiros)
        continue;
      }
      A.hs = seq;
      let ok = !A.bloq;
      const dmg = +h[1] || 0,
        W = AC_ARMA[h[5]],
        doBot = typeof h[4] === 'string' && h[4] !== ''; // tiro de um bot do dono da sala (não é ele atirando)
      if (ok && !(dmg > 0 && dmg <= (W ? W[0] * W[1] : 200) * 1.35)) (ok = false), acMarca(c, 'dano impossível', 2);
      if (ok && !doBot) {
        A.jan = A.jan.filter((x) => now - x[0] < 1000);
        const soma = A.jan.reduce((t, x) => t + x[1], 0) + dmg;
        if (soma > AC.dps) (ok = false), acMarca(c, 'tiro rápido demais', 1);
        else A.jan.push([now, dmg]);
      }
      // longe demais? (quando o alvo é outro jogador da mesma sala)
      const alvo = typeof h[0] === 'string' ? clients.get(h[0]) : null;
      if (ok && !doBot && alvo && alvo.code === code && alvo.pr && Array.isArray(alvo.pr.p) && P) {
        const d = Math.hypot(+alvo.pr.p[0] - P[0], +alvo.pr.p[2] - P[2]);
        if (d > AC.longe) (ok = false), acMarca(c, 'tiro de longe demais', 1);
      }
      if (ok && alvo && alvo.ac && alvo.code === code) {
        // quem levou muito dano e não cai: vida infinita
        const L = alvo.ac;
        L.lev = L.lev.filter((x) => now - x[0] < 10000);
        L.lev.push([now, dmg]);
        const tot = L.lev.reduce((t, x) => t + x[1], 0);
        if (tot > 2600 && alvo.pr.st === 'play') {
          L.lev.length = 0;
          acMarca(alvo, 'não morre (vida infinita)', 3);
        }
      }
      if (ok) fica.push(h);
      else {
        A.ruim.add(seq);
        if (A.ruim.size > 300) A.ruim.delete(A.ruim.values().next().value);
      }
    }
    pr.h = fica;
  }
  // Bandeirão WB: só quem tem de verdade
  if (!c.bdw) {
    if (pr.em === 'bandeirao_wb') pr.em = null;
    if (pr.bw) delete pr.bw;
  }
  // v339: camisa da Lenda também
  const rp = Array.isArray(pr.lk) && pr.lk[8];
  if (!c.ldT && Array.isArray(rp) && rp.some((x) => LD_ID.test(String(x)) && !(c.ld && c.ld.has(x)))) pr.lk[8] = rp.filter((x) => !LD_ID.test(String(x)) || (c.ld && c.ld.has(x)));
}
function onPresence(c, pr) {
  if (!pr || typeof pr !== 'object') return;
  try {
    acPresenca(c, pr); // v263
  } catch (e) {}
  // selo e ID vêm da conta conferida aqui no servidor (ninguém finge ser verificado)
  if (c.uid) {
    pr.u = c.uid;
    if (c.vf) pr.vf = c.vf;
    else delete pr.vf;
  } else delete pr.vf;
  const oldCode = c.code,
    oldLight = lightKey(c.pr);
  c.pr = pr;
  c.code = okCode(pr.s) ? pr.s : null;
  const full = pack({ t: 'p', id: c.id, pr }),
    lightChanged = lightKey(pr) !== oldLight,
    lmsg = lightChanged ? pack({ t: 'p', id: c.id, pr: light(pr) }) : null;
  for (const o of clients.values()) {
    if (o === c) continue;
    if (c.code && o.code === c.code) send(o, full);
    else if (lmsg) send(o, lmsg);
  }
  // entrou numa sala nova: recebe o estado completo de quem já está nela
  if (c.code && c.code !== oldCode) {
    for (const o of clients.values()) if (o !== c && o.code === c.code && o.pr) send(c, { t: 'p', id: o.id, pr: o.pr });
  }
  // saiu da sala: quem ficou lá recebe o resumo dele (o jogo tira ele da partida)
  if (oldCode && oldCode !== c.code && !lightChanged) {
    const m = pack({ t: 'p', id: c.id, pr: light(pr) });
    for (const o of clients.values()) if (o !== c && o.code === oldCode) send(o, m);
  }
}
function onMessage(c, text) {
  const now = Date.now();
  if (now - c.rateT > 1000) {
    c.rateT = now;
    c.rateN = 0;
  }
  if (++c.rateN > MAX_RATE) return;
  let m;
  try {
    m = JSON.parse(text);
  } catch (e) {
    return;
  }
  if (!m || typeof m !== 'object') return;
  if (m.t === 'p') onPresence(c, m.pr);
  else if (m.t === 'auth') {
    c.cid = typeof m.cid === 'string' ? m.cid.slice(0, 24) : null; // v288: qual aba/página é
    wsAuth(c, typeof m.tk === 'string' ? m.tk : null);
  }
  else if (m.t === 'e' && typeof m.ev === 'string' && m.ev.length < 32 && m.ev !== 'verif') {
    const msg = pack({ t: 'e', id: c.id, ev: m.ev, d: m.d });
    for (const o of clients.values()) if (o !== c && (!c.code || o.code === c.code)) send(o, msg);
  } else if (m.t === 'ping') send(c, { t: 'pong' });
}

// =====================================================================
//  CONTAS — usuário e senha, progresso na nuvem, amigos por ID,
//  convites, presentes e o Painel do Criador.
//  As contas ficam num banco de dados grátis (Supabase). Sem ele, ficam num
//  arquivo aqui do lado (bom para testar, mas o Render grátis apaga ao reiniciar).
// =====================================================================
// tira aspas e espaços que vêm junto quando cola no celular
const envLimpo = (k) => String(process.env[k] || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
function arrumaUrl(u) {
  u = u.replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  // colou o link do painel (supabase.com/dashboard/project/XXXX)? vira o endereço certo
  const m = u.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
  if (m) return 'https://' + m[1] + '.supabase.co';
  if (/^[a-z0-9]{15,}$/i.test(u)) return 'https://' + u + '.supabase.co'; // colou só o código do projeto
  if (u && !/^https?:\/\//.test(u)) u = 'https://' + u;
  return u;
}
const SB_URL = arrumaUrl(envLimpo('SUPABASE_URL'));
const SB_KEY = envLimpo('SUPABASE_KEY');
const ADMIN = envLimpo('ADMIN').toLowerCase(); // seu nome de usuário: vira o Criador
const SEGREDO = process.env.SEGREDO || (SB_KEY ? crypto.createHash('sha256').update('wb-token|' + SB_KEY).digest('hex') : crypto.randomBytes(32).toString('hex'));
const DADOS = path.join(__dirname, 'dados', 'contas.json');
const PUB_COLS = 'uid,usuario,nome,vf,admin,banido,acesso,visto';
// v141: avatar, banner e personagem também vêm nas listas de amigos (antes só vinham no perfil completo)
const PUB_SEL = PUB_COLS + ',av:perfil->>av,bn:perfil->>bn,ch:perfil->>ch';
const enc = encodeURIComponent;
const agora = () => new Date().toISOString();

async function sbReq(method, query, body, prefer) {
  return sbT('contas', method, query, body, prefer);
}
async function sbT(tabela, method, query, body, prefer) {
  const h = { apikey: SB_KEY, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (/^eyJ/.test(SB_KEY)) h.Authorization = 'Bearer ' + SB_KEY; // chave antiga (service_role)
  if (prefer) h.Prefer = prefer;
  const r = await fetch(SB_URL + '/rest/v1/' + tabela + query, { method, headers: h, body: body == null ? undefined : JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) {
    const e = new Error('banco ' + r.status + ' ' + t.slice(0, 300));
    e.status = r.status;
    throw e;
  }
  return t ? JSON.parse(t) : null;
}
function contaNova(o) {
  return Object.assign({ perfil: {}, stats: {}, amigos: [], pedidos: [], enviados: [], caixa: [], vf: 0, admin: false, acesso: [], banido: false, criado: agora(), visto: agora() }, o);
}
function bancoSupabase() {
  return {
    nome: 'supabase',
    async get(uid) {
      return (await sbReq('GET', '?uid=eq.' + enc(uid) + '&select=*'))[0] || null;
    },
    async byUser(u) {
      return (await sbReq('GET', '?usuario=eq.' + enc(u) + '&select=*'))[0] || null;
    },
    // v151: contas com esse nick (sem diferenciar maiúscula/minúscula)
    async byNome(n) {
      const q = String(n).replace(/[*%,()"\\]/g, '_');
      return sbReq('GET', '?nome=ilike.' + enc(q) + '&select=uid,nome&limit=10');
    },
    // v213: Painel do Criador: procura pelo pedaço do nick
    async byNomeParte(n) {
      const q = String(n).replace(/[*%,()"\\]/g, '_');
      return sbReq('GET', '?nome=ilike.*' + enc(q) + '*&select=uid,nome,vf&limit=20');
    },
    async many(uids) {
      if (!uids.length) return [];
      return sbReq('GET', '?uid=in.(' + uids.map(enc).join(',') + ')&select=' + PUB_SEL);
    },
    async insert(row) {
      try {
        return (await sbReq('POST', '', row, 'return=representation'))[0];
      } catch (e) {
        if (e.status === 409) return null; // usuário ou ID já existe
        throw e;
      }
    },
    async update(uid, patch) {
      return (await sbReq('PATCH', '?uid=eq.' + enc(uid), patch, 'return=representation'))[0] || null;
    },
    async remove(uid) {
      await sbReq('DELETE', '?uid=eq.' + enc(uid));
    },
    async maiorId() {
      // as contas mais novas têm os maiores IDs
      const r = await sbReq('GET', '?select=uid&order=criado.desc&limit=200');
      let m = 0;
      for (const x of r) if (ID6.test(x.uid)) m = Math.max(m, +x.uid);
      return m ? String(m) : null;
    },
    async byOld(old) {
      return (await sbReq('GET', '?perfil->>uidAntigo=eq.' + enc(old) + '&select=*'))[0] || null;
    },
    async todas() {
      return sbReq('GET', '?select=uid,usuario,criado,amigos,pedidos,enviados,perfil&order=criado.asc&limit=10000');
    },
    async resumo() {
      return sbReq('GET', '?select=uid,criado,visto,vf,banido,eventos&limit=20000');
    },
    async onlineInfo(uids) {
      if (!uids.length) return [];
      return sbReq('GET', '?uid=in.(' + uids.map(enc).join(',') + ')&select=uid,nome,vf,banido,rp:stats->rp,st4:stats->st4,oculto:perfil->oculto,av:perfil->av,bn:perfil->bn,ch:perfil->ch,tt:perfil->tt'); // v178: avatar e banner na lista
    },
    async comEmail() {
      return sbReq('GET', '?select=uid,nome,email,banido,eventos&email=not.is.null&limit=20000');
    },
    async comPush() {
      return sbReq('GET', '?select=uid,nome,push,visto,banido&push=not.is.null&limit=20000'); // v254
    },
    // v247: jogadores vistos por último (pra sugestão de amigos)
    async sugestoes() {
      return sbReq('GET', '?select=uid,nome,vf,banido,visto,amigos,av:perfil->>av,bn:perfil->>bn,ch:perfil->>ch,oculto:perfil->oculto,bloq:perfil->bloq&order=visto.desc.nullslast&limit=400');
    },
    async ranking() {
      const q = 'uid,nome,vf,banido,rp:stats->rp,st4:stats->st4,wins:stats->wins,kills:stats->kills,tmp:stats->tmp,tt:perfil->tt,av:perfil->>av,bn:perfil->>bn,ch:perfil->>ch'; // v202 (v239: avatar e banner no ranking)
      try {
        return await sbReq('GET', '?select=' + q + ',guilda&limit=5000');
      } catch (e) {
        return sbReq('GET', '?select=' + q + '&limit=5000'); // banco ainda sem a atualização v113
      }
    },
  };
}
function bancoLocal() {
  const M = new Map();
  try {
    for (const r of JSON.parse(fs.readFileSync(DADOS, 'utf8'))) M.set(r.uid, r);
  } catch (e) {}
  let t = null;
  const save = () => {
    if (t) return;
    t = setTimeout(() => {
      t = null;
      try {
        fs.mkdirSync(path.dirname(DADOS), { recursive: true });
        fs.writeFileSync(DADOS + '.tmp', JSON.stringify([...M.values()]));
        fs.renameSync(DADOS + '.tmp', DADOS);
      } catch (e) {
        console.warn('contas: não deu para salvar o arquivo', e.message);
      }
    }, 1000);
  };
  const cp = (r) => (r ? JSON.parse(JSON.stringify(r)) : null);
  const pub = (r) => {
    const o = {};
    for (const k of PUB_COLS.split(',')) o[k] = r[k];
    for (const k of ['av', 'bn', 'ch', 'tt']) o[k] = r.perfil ? r.perfil[k] : undefined; // v141 (+ título v202)
    return cp(o);
  };
  return {
    nome: 'arquivo',
    async get(uid) {
      return cp(M.get(uid));
    },
    async byUser(u) {
      for (const r of M.values()) if (r.usuario === u) return cp(r);
      return null;
    },
    async byNome(n) {
      const k = String(n).toLowerCase();
      return [...M.values()].filter((r) => String(r.nome || '').toLowerCase() === k).map((r) => ({ uid: r.uid, nome: r.nome }));
    },
    async byNomeParte(n) {
      const k = String(n).toLowerCase();
      return [...M.values()].filter((r) => String(r.nome || '').toLowerCase().includes(k)).slice(0, 20).map((r) => ({ uid: r.uid, nome: r.nome, vf: r.vf | 0 }));
    },
    async many(uids) {
      return uids.map((u) => M.get(u)).filter(Boolean).map(pub);
    },
    async insert(row) {
      if (M.has(row.uid)) return null;
      for (const r of M.values()) if (r.usuario === row.usuario) return null;
      M.set(row.uid, contaNova(cp(row)));
      save();
      return cp(M.get(row.uid));
    },
    async update(uid, patch) {
      const r = M.get(uid);
      if (!r) return null;
      Object.assign(r, cp(patch));
      if (r.uid !== uid) {
        M.delete(uid);
        M.set(r.uid, r);
      }
      save();
      return cp(r);
    },
    async remove(uid) {
      M.delete(uid);
      save();
    },
    async maiorId() {
      let m = 0;
      for (const k of M.keys()) if (ID6.test(k)) m = Math.max(m, +k);
      return m ? String(m) : null;
    },
    async todas() {
      return [...M.values()].map(cp);
    },
    async resumo() {
      return [...M.values()].map(cp);
    },
    async byOld(old) {
      for (const r of M.values()) if (r.perfil && r.perfil.uidAntigo === old) return cp(r);
      return null;
    },
    async onlineInfo(uids) {
      return uids
        .map((u) => M.get(u))
        .filter(Boolean)
        .map((r) => ({ uid: r.uid, nome: r.nome, vf: r.vf, banido: r.banido, rp: (r.stats || {}).rp, st4: (r.stats || {}).st4, oculto: (r.perfil || {}).oculto, av: (r.perfil || {}).av, bn: (r.perfil || {}).bn, ch: (r.perfil || {}).ch, tt: (r.perfil || {}).tt }));
    },
    async comEmail() {
      return [...M.values()].filter((r) => r.email).map((r) => ({ uid: r.uid, nome: r.nome, email: r.email, banido: r.banido, eventos: r.eventos || [] }));
    },
    async comPush() {
      return [...M.values()].filter((r) => r.push).map((r) => ({ uid: r.uid, nome: r.nome, push: r.push, visto: r.visto, banido: r.banido })); // v254
    },
    async sugestoes() {
      return [...M.values()]
        .sort((x, y) => (Date.parse(y.visto) || 0) - (Date.parse(x.visto) || 0))
        .slice(0, 400)
        .map((r) => ({ uid: r.uid, nome: r.nome, vf: r.vf, banido: r.banido, visto: r.visto, amigos: r.amigos || [], av: (r.perfil || {}).av, bn: (r.perfil || {}).bn, ch: (r.perfil || {}).ch, oculto: (r.perfil || {}).oculto, bloq: (r.perfil || {}).bloq }));
    },
    async ranking() {
      return [...M.values()].map((r) => ({ uid: r.uid, nome: r.nome, vf: r.vf, banido: r.banido, guilda: r.guilda || null, rp: (r.stats || {}).rp, st4: (r.stats || {}).st4, wins: (r.stats || {}).wins, kills: (r.stats || {}).kills, tmp: (r.stats || {}).tmp, tt: (r.perfil || {}).tt, av: (r.perfil || {}).av, bn: (r.perfil || {}).bn, ch: (r.perfil || {}).ch }));
    },
  };
}
const DB = SB_URL && SB_KEY ? bancoSupabase() : bancoLocal();
// ---- guildas, denúncias e configurações (eventos) ----
function extraSupabase() {
  const um = async (t, q) => (await sbT(t, 'GET', q))[0] || null;
  return {
    g: {
      get: (id) => um('guildas', '?id=eq.' + enc(id) + '&select=*'),
      byChave: (k) => um('guildas', '?chave=eq.' + enc(k) + '&select=*'),
      list: () => sbT('guildas', 'GET', '?select=id,nome,tag,emblema,descr,membros,aberta,criado&limit=2000'),
      async insert(row) {
        try {
          return (await sbT('guildas', 'POST', '', row, 'return=representation'))[0];
        } catch (e) {
          if (e.status === 409) return null;
          throw e;
        }
      },
      update: async (id, p) => (await sbT('guildas', 'PATCH', '?id=eq.' + enc(id), p, 'return=representation'))[0] || null,
      remove: (id) => sbT('guildas', 'DELETE', '?id=eq.' + enc(id)),
    },
    d: {
      insert: async (row) => (await sbT('denuncias', 'POST', '', row, 'return=representation'))[0],
      list: (st) => sbT('denuncias', 'GET', '?status=eq.' + enc(st || 'aberta') + '&order=criado.desc&limit=100&select=*'),
      update: (id, p) => sbT('denuncias', 'PATCH', '?id=eq.' + enc(id), p),
    },
    p: {
      get: (id) => um('pedidos', '?id=eq.' + enc(id) + '&select=*'),
      insert: async (row) => (await sbT('pedidos', 'POST', '', row, 'return=representation'))[0],
      update: (id, p) => sbT('pedidos', 'PATCH', '?id=eq.' + enc(id), p),
      async marcaPago(id, mpId) {
        // só muda se ainda não estava pago (evita entregar duas vezes)
        const r = await sbT('pedidos', 'PATCH', '?id=eq.' + enc(id) + '&status=neq.pago', { status: 'pago', mp_id: mpId, pago: agora() }, 'return=representation');
        return !!(r && r.length);
      },
      lista: (uid) => sbT('pedidos', 'GET', (uid ? '?uid=eq.' + enc(uid) + '&' : '?status=eq.pago&') + 'order=criado.desc&limit=100&select=*'),
    },
    c: {
      get: async (k) => {
        const r = await um('config', '?k=eq.' + enc(k) + '&select=v');
        return r ? r.v : null;
      },
      set: (k, v) => sbT('config', 'POST', '', { k, v }, 'resolution=merge-duplicates'),
    },
  };
}
function extraLocal() {
  const ARQ = path.join(__dirname, 'dados', 'extra.json');
  let X = { guildas: {}, denuncias: [], config: {}, n: 0 };
  try {
    X = Object.assign(X, JSON.parse(fs.readFileSync(ARQ, 'utf8')));
  } catch (e) {}
  let t = null;
  const save = () => {
    if (t) return;
    t = setTimeout(() => {
      t = null;
      try {
        fs.mkdirSync(path.dirname(ARQ), { recursive: true });
        fs.writeFileSync(ARQ, JSON.stringify(X));
      } catch (e) {}
    }, 800);
  };
  const cp = (r) => (r == null ? null : JSON.parse(JSON.stringify(r)));
  X.pedidos = X.pedidos || {};
  return {
    p: {
      get: async (id) => cp(X.pedidos[id] || null),
      async insert(row) {
        X.pedidos[row.id] = Object.assign({ status: 'aberto', criado: agora() }, cp(row));
        save();
        return cp(X.pedidos[row.id]);
      },
      async update(id, p) {
        if (X.pedidos[id]) Object.assign(X.pedidos[id], cp(p));
        save();
      },
      async marcaPago(id, mpId) {
        const q = X.pedidos[id];
        if (!q || q.status === 'pago') return false;
        Object.assign(q, { status: 'pago', mp_id: mpId, pago: agora() });
        save();
        return true;
      },
      lista: async (uid) =>
        cp(
          Object.values(X.pedidos)
            .filter((q) => (uid ? q.uid === uid : q.status === 'pago'))
            .sort((a, b) => (a.criado < b.criado ? 1 : -1))
            .slice(0, 100),
        ),
    },
    g: {
      get: async (id) => cp(X.guildas[id]),
      byChave: async (k) => cp(Object.values(X.guildas).find((g) => g.chave === k) || null),
      list: async () => cp(Object.values(X.guildas)),
      async insert(row) {
        if (X.guildas[row.id] || Object.values(X.guildas).some((g) => g.chave === row.chave)) return null;
        X.guildas[row.id] = cp(row);
        save();
        return cp(row);
      },
      async update(id, p) {
        if (!X.guildas[id]) return null;
        Object.assign(X.guildas[id], cp(p));
        save();
        return cp(X.guildas[id]);
      },
      async remove(id) {
        delete X.guildas[id];
        save();
      },
    },
    d: {
      async insert(row) {
        const r = Object.assign({ id: ++X.n, status: 'aberta', criado: agora() }, cp(row));
        X.denuncias.push(r);
        X.denuncias = X.denuncias.slice(-500);
        save();
        return cp(r);
      },
      list: async (st) => cp(X.denuncias.filter((d) => d.status === (st || 'aberta')).reverse().slice(0, 100)),
      async update(id, p) {
        const d = X.denuncias.find((x) => String(x.id) === String(id));
        if (d) Object.assign(d, cp(p));
        save();
      },
    },
    c: {
      get: async (k) => cp(X.config[k] === undefined ? null : X.config[k]),
      async set(k, v) {
        X.config[k] = cp(v);
        save();
      },
    },
  };
}
const XB = DB.nome === 'supabase' ? extraSupabase() : extraLocal();
if (DB.nome === 'arquivo') console.log('⚠️  Contas num arquivo local (sem SUPABASE_URL/SUPABASE_KEY): no Render grátis elas somem quando ele reinicia.');
// diagnóstico do banco: explica em português o que está errado (aparece em /status e no Log)
let DIAG = { ok: DB.nome !== 'supabase', msg: DB.nome === 'supabase' ? 'testando...' : 'sem Supabase: contas num arquivo (somem quando o Render reinicia)' };
function explicaErro(e) {
  const t = String((e && e.message) || e);
  if (/fetch is not defined/i.test(t)) return 'Node antigo no Render. Crie a variável NODE_VERSION com o valor 20 e salve.';
  if (/Invalid API key|Invalid JWT|No API key|apikey|JWS|JWT|401/.test(t) && !/PGRST205|relation/.test(t))
    return 'A SUPABASE_KEY está errada. Copie de novo a chave Secret (sb_secret_...) em Project Settings > API Keys, sem espaço.';
  if (/PGRST205|Could not find the table|relation .* does not exist|404/.test(t)) return 'A tabela "contas" não existe. Rode o arquivo contas.sql no SQL Editor do Supabase (tem que aparecer Success).';
  if (/permission denied|42501|403/.test(t)) return 'Falta permissão na tabela. Rode o contas.sql de novo no SQL Editor (as linhas do final dão a permissão).';
  if (/ENOTFOUND|EAI_AGAIN|Invalid URL|fetch failed|ECONNREFUSED|getaddrinfo/.test(t))
    return 'A SUPABASE_URL está errada (ou o projeto está pausado). Tem que ser tipo https://abcdxyz.supabase.co — e confira no supabase.com se o projeto não está "Paused".';
  if (/PGRST|column/.test(t)) return 'A tabela "contas" está diferente do esperado. Rode o contas.sql de novo. Detalhe: ' + t.slice(0, 160);
  return 'Erro do banco: ' + t.slice(0, 200);
}
async function testaBanco() {
  if (DB.nome !== 'supabase') return DIAG;
  try {
    await sbReq('GET', '?select=uid&limit=1');
    DIAG = { ok: true, msg: 'Supabase funcionando ✅' };
    // a atualização v113 (guildas, denúncias, eventos, e-mail) já foi rodada?
    try {
      await sbReq('GET', '?select=email,guilda,reset,eventos&limit=1');
      await sbT('guildas', 'GET', '?select=id&limit=1');
      await sbT('denuncias', 'GET', '?select=id&limit=1');
      await sbT('config', 'GET', '?select=k&limit=1');
    } catch (e) {
      DIAG = { ok: false, msg: 'Falta rodar o arquivo atualizacao_v113.sql no SQL Editor do Supabase (guildas, denúncias, eventos e e-mail não funcionam sem ele).' };
      console.log('Contas (banco):', DIAG.msg);
      return DIAG;
    }
    try {
      await sbReq('GET', '?select=diamantes,itens_pagos,idade&limit=1');
      await sbT('pedidos', 'GET', '?select=id&limit=1');
    } catch (e) {
      DIAG = { ok: false, msg: 'Falta rodar o arquivo atualizacao_v115.sql no SQL Editor do Supabase (a loja de diamantes não funciona sem ele).' };
      console.log('Contas (banco):', DIAG.msg);
      return DIAG;
    }
  } catch (e) {
    DIAG = { ok: false, msg: explicaErro(e) };
  }
  console.log('Contas (banco):', DIAG.msg, '| URL usada:', SB_URL);
  return DIAG;
}
testaBanco().then(migraIds);

// ---- senha (scrypt com sal: nem quem abrir o banco vê a senha) ----
const scryptP = (s, salt) => new Promise((ok, no) => crypto.scrypt(s, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? no(e) : ok(k))));
async function hashSenha(s) {
  const salt = crypto.randomBytes(16);
  return 's1$' + salt.toString('hex') + '$' + (await scryptP(s, salt)).toString('hex');
}
async function confereSenha(s, h) {
  const p = String(h || '').split('$');
  if (p.length !== 3 || p[0] !== 's1') return false;
  const k = await scryptP(s, Buffer.from(p[1], 'hex')),
    want = Buffer.from(p[2], 'hex');
  return want.length === k.length && crypto.timingSafeEqual(want, k);
}
const SENHA_FALSA = 's1$' + '0'.repeat(32) + '$' + '0'.repeat(64); // mesma demora quando o usuário não existe

// ---- sessão: "crachá" assinado, vale 60 dias ----
function fazToken(uid, sess) {
  const body = Buffer.from(JSON.stringify(sess ? { u: uid, e: Date.now() + 60 * 864e5, s: sess } : { u: uid, e: Date.now() + 60 * 864e5 })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', SEGREDO).update(body).digest('base64url');
}
// v285: UMA SESSÃO POR CONTA. Cada login cria uma sessão nova e a de antes para de valer
// (o outro aparelho ou navegador é desconectado na hora). Fica guardado em XB.c 'sessoes'.
const SESS = { m: null, p: null, salvaT: 0 };
async function sessMapa() {
  if (SESS.m) return SESS.m;
  if (!SESS.p)
    SESS.p = XB.c
      .get('sessoes')
      .catch(() => null)
      .then((x) => (SESS.m = SESS.m || new Map(Object.entries(x && typeof x === 'object' && !Array.isArray(x) ? x : {}))));
  return SESS.p;
}
// v288: grava juntando com o que está no banco (no deploy do Render roda um servidor novo junto
// com o velho por alguns segundos; assim um não apaga a sessão que o outro acabou de criar)
SESS.suja = new Set();
SESS.lido = new Map();
async function sessGrava() {
  if (!SESS.m || !SESS.suja.size) return;
  const muda = [...SESS.suja];
  SESS.suja.clear();
  try {
    const x = await XB.c.get('sessoes').catch(() => null),
      tudo = x && typeof x === 'object' && !Array.isArray(x) ? x : {};
    for (const u of muda) if (SESS.m.has(u)) tudo[u] = SESS.m.get(u);
    await XB.c.set('sessoes', tudo);
  } catch (e) {
    muda.forEach((u) => SESS.suja.add(u));
  }
}
function sessSalva(uid) {
  if (uid) SESS.suja.add(uid);
  clearTimeout(SESS.salvaT);
  SESS.salvaT = setTimeout(sessGrava, 1500);
}
// lê de novo do banco a sessão dessa conta (no máximo 1 vez a cada 5 s por conta)
async function sessRelê(uid) {
  const ag = Date.now();
  if ((SESS.lido.get(uid) || 0) > ag - 5000) return;
  SESS.lido.set(uid, ag);
  if (SESS.lido.size > 5000) SESS.lido.clear();
  try {
    const x = await XB.c.get('sessoes');
    if (x && typeof x === 'object' && typeof x[uid] === 'string' && !SESS.suja.has(uid)) SESS.m.set(uid, x[uid]);
  } catch (e) {}
}
const sessId = () => crypto.randomBytes(6).toString('base64url');
// login novo: sessão nova (gravada na hora) e quem estava conectado com essa conta cai
async function sessNova(uid) {
  const M = await sessMapa(),
    s = sessId();
  M.set(uid, s);
  SESS.suja.add(uid);
  await sessGrava();
  SESS.lido.set(uid, Date.now());
  try {
    for (const o of porConta.get(uid) || []) {
      send(o, { t: 'outro', mesma: false });
      porConta.get(uid).delete(o);
      o.uid = null;
      o.vf = 0;
    }
  } catch (e) {}
  return s;
}
// 'ok' ou 'outro' (a conta entrou em outro lugar depois). Sem sessão guardada: quem chegar primeiro fica.
async function sessConfere(uid, s) {
  const M = await sessMapa();
  if (M.get(uid) && M.get(uid) !== s) await sessRelê(uid); // antes de derrubar, confere no banco
  const atual = M.get(uid);
  if (!atual) {
    M.set(uid, s);
    sessSalva(uid);
    return 'ok';
  }
  return s === atual ? 'ok' : 'outro';
}
// ---- v286: ENTRAR COM GOOGLE ----
// O jogo manda o "crachá" que o Google deu (ID token). O servidor pergunta pro Google se ele é de
// verdade, se é pro WorldBullet (GOOGLE_CLIENT_ID no Render) e de qual conta Google é.
// Fica guardado em XB.c 'google': conta Google (sub) -> { u: ID no jogo, e: e-mail }.
const GOOGLE_IDS = (envLimpo('GOOGLE_CLIENT_ID') || '').split(/[\s,]+/).filter(Boolean);
const GGL = { m: null, p: null };
async function ggMapa() {
  if (GGL.m) return GGL.m;
  if (!GGL.p)
    GGL.p = XB.c
      .get('google')
      .catch(() => null)
      .then((x) => (GGL.m = GGL.m || new Map(Object.entries(x && typeof x === 'object' && !Array.isArray(x) ? x : {}))));
  return GGL.p;
}
const ggSalva = () => XB.c.set('google', Object.fromEntries(GGL.m || [])).catch((e) => console.warn('google: não salvou', e.message));
const ggMascara = (e) => {
  const [a, d] = String(e || '').split('@');
  return a && d ? a.slice(0, 2) + '***@' + d : '';
};
async function ggConfere(cred) {
  if (!GOOGLE_IDS.length) throw new Erro(400, 'O login com Google ainda não foi ligado no servidor.');
  if (typeof cred !== 'string' || cred.length < 100 || cred.length > 4096) throw new Erro(400, 'Login do Google inválido.');
  let j = null;
  try {
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cred));
    j = await r.json();
    if (!r.ok) j = null;
  } catch (e) {}
  if (!j || !j.sub) throw new Erro(401, 'O Google não confirmou o login. Tente de novo.');
  if (!GOOGLE_IDS.includes(j.aud)) throw new Erro(401, 'Esse login do Google não é do WorldBullet.');
  if (j.iss !== 'accounts.google.com' && j.iss !== 'https://accounts.google.com') throw new Erro(401, 'Login do Google inválido.');
  if (!(+j.exp * 1000 > Date.now())) throw new Erro(401, 'O login do Google expirou. Tente de novo.');
  const ok = j.email_verified === true || j.email_verified === 'true';
  return { sub: String(j.sub), email: ok ? String(j.email || '').slice(0, 120) : '', nome: String(j.given_name || j.name || '').slice(0, 40) };
}
// v310: conta criada sem querer pelo Google (nova, nunca jogou, nada comprado): o Google pode sair dela
function ggVazia(o) {
  if (!o || o.admin) return false;
  if (n0((o.stats || {}).matches) > 0 || arr(o.itens_pagos).length || n0(o.diamantes) > 100) return false;
  return Date.now() - (Date.parse(o.criado || 0) || 0) < 7 * 864e5;
}
// v310: põe o Google na conta uid (se estava numa conta vazia criada sem querer, muda pra cá)
async function ggPoe(G, M, uid) {
  const ja = M.get(G.sub);
  if (ja && ja.u !== uid) {
    const outra = await DB.get(ja.u).catch(() => null);
    if (outra && !ggVazia(outra)) throw new Erro(409, 'Essa conta Google já está ligada a outra conta do jogo (@' + outra.usuario + '). Entre nela e exclua (Perfil → Excluir conta) se não usa mais.');
    if (outra) console.log('🔁 Google saiu da conta vazia', outra.uid, '→', uid);
  }
  for (const [k, v] of [...M]) if (v.u === uid && k !== G.sub) M.delete(k); // uma conta Google por conta
  M.set(G.sub, { u: uid, e: G.email });
  await ggSalva();
}
async function ggDono(cred, uid) {
  const G = await ggConfere(cred),
    v = (await ggMapa()).get(G.sub);
  return !!v && v.u === uid;
}
function leTokenS(t) {
  if (typeof t !== 'string' || t.length > 400) return null;
  const [body, sig] = t.split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', SEGREDO).update(body).digest(),
    got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const o = JSON.parse(Buffer.from(body, 'base64url').toString());
    // crachá antigo (de antes da v285) não tem sessão: a sessão dele é o próprio crachá
    const ss = typeof o.s === 'string' ? o.s : 'L' + crypto.createHash('sha256').update(t).digest('base64url').slice(0, 12);
    return o && typeof o.u === 'string' && o.e > Date.now() ? { u: o.u, s: ss } : null;
  } catch (e) {
    return null;
  }
}
function leToken(t) {
  if (typeof t !== 'string' || t.length > 400) return null;
  const [body, sig] = t.split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', SEGREDO).update(body).digest(),
    got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const o = JSON.parse(Buffer.from(body, 'base64url').toString());
    return o && typeof o.u === 'string' && o.e > Date.now() ? o.u : null;
  } catch (e) {
    return null;
  }
}

// ---- limites contra abuso ----
const RL = new Map();
function estourou(key, max, ms) {
  const now = Date.now();
  let r = RL.get(key);
  if (!r || now - r[0] > ms) RL.set(key, (r = [now, 0]));
  return ++r[1] > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, r] of RL) if (now - r[0] > 3600e3) RL.delete(k);
}, 600e3).unref();

const okUid = (s) => typeof s === 'string' && /^[1-9]\d{5,8}$/.test(s); // 6 números (antigos: 9)
const okUser = (s) => typeof s === 'string' && /^[a-z0-9_.]{3,16}$/.test(s);
const limpaTxt = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, n);
const limpaNome = (s) => limpaTxt(s, 14) || 'Jogador';
// v151: nick é único (ninguém usa o nick de outro) e cada conta troca 1 vez de graça
async function nomeLivre(nome, uid) {
  const k = String(nome).toLowerCase();
  if (k === 'jogador') return false;
  const L = await DB.byNome(nome);
  return !arr(L).some((x) => x.uid !== uid && String(x.nome || '').toLowerCase() === k);
}
// v158: números das contas pro Painel do Criador (guarda 1 minuto)
const NUM = { t: 0, v: null };
async function numerosContas() {
  if (NUM.v && Date.now() - NUM.t < 60e3) return NUM.v;
  const rows = arr(await DB.resumo().catch(() => []));
  if (PROX_ID == null) await proxId().then(() => PROX_ID--);
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10),
    dia = Date.now() - 864e5,
    sem = Date.now() - 7 * 864e5,
    T = obj(await XB.c.get('excluidas').catch(() => null));
  const v = {
    criadas: Math.max(rows.length, (PROX_ID || 100001) - 100001),
    ativas: rows.length,
    excluidas: Math.max(Object.keys(T).length, (PROX_ID || 100001) - 100001 - rows.length),
    banidas: rows.filter((r) => { const B = banInfo(r); return B && (!B.ate || B.ate > Date.now()); }).length,
    novasHoje: rows.filter((r) => String(r.criado || '').length && new Date(Date.parse(r.criado) - 3 * 3600e3).toISOString().slice(0, 10) === hoje).length,
    ativos24h: rows.filter((r) => Date.parse(r.visto) > dia).length,
    ativos7d: rows.filter((r) => Date.parse(r.visto) > sem).length,
    verificadas: rows.filter((r) => (r.vf | 0) > 0).length,
  };
  NUM.t = Date.now();
  NUM.v = v;
  return v;
}
const nomeTrocas = (r) => arr(r.eventos).filter((x) => x === 'nm').length;
const objOk = (o, max) => !!o && typeof o === 'object' && !Array.isArray(o) && JSON.stringify(o).length <= max;
const arr = (a) => (Array.isArray(a) ? a : []);
// IDs em ordem de chegada: a 1ª conta é 100001, a 2ª 100002...
const ID6 = /^[1-9]\d{5}$/;
let PROX_ID = null;
async function proxId() {
  if (PROX_ID == null) {
    const r = await DB.maiorId();
    PROX_ID = Math.max(100001, (r ? +r : 100000) + 1);
  }
  return String(PROX_ID++);
}
// contas antigas (ID de 9 números) ganham ID novo na ordem em que foram criadas
async function migraIds() {
  try {
    const rows = await DB.todas();
    const velhas = rows.filter((r) => !ID6.test(r.uid));
    if (!velhas.length) return;
    let n = Math.max(100000, ...rows.filter((r) => ID6.test(r.uid)).map((r) => +r.uid)) + 1;
    velhas.sort((a, b) => (Date.parse(a.criado) || 0) - (Date.parse(b.criado) || 0) || (a.uid < b.uid ? -1 : 1));
    const M = {};
    for (const r of velhas) M[r.uid] = String(n++);
    const troca = (a) => arr(a).map((x) => M[x] || x);
    // 1) listas de amigos/pedidos de todo mundo  2) o ID de cada conta antiga
    for (const r of rows) {
      const L = [r.amigos, r.pedidos, r.enviados];
      if (L.some((a) => arr(a).some((x) => M[x]))) await DB.update(r.uid, { amigos: troca(r.amigos), pedidos: troca(r.pedidos), enviados: troca(r.enviados) });
    }
    for (const r of velhas) await DB.update(r.uid, { uid: M[r.uid], perfil: Object.assign({}, obj(r.perfil), { uid: M[r.uid], uidAntigo: r.uid }) });
    PROX_ID = null;
    RANK.t = 0;
    console.log('IDs novos:', velhas.map((r) => r.usuario + ' ' + r.uid + ' -> ' + M[r.uid]).join(', '));
  } catch (e) {
    console.warn('não deu para trocar os IDs agora:', e.message);
  }
}
const novoId = () => crypto.randomBytes(5).toString('hex');

// quem está conectado com qual conta (para amigos online e convites)
const porConta = new Map(); // uid -> Set(cliente)
function avisa(uid, msg) {
  const S = porConta.get(uid);
  if (S) for (const c of S) send(c, msg);
}
function onlineDe(uid) {
  const S = porConta.get(uid);
  if (!S || !S.size) return null;
  let st = 'lobby',
    sala = null;
  for (const c of S) {
    if (c.pr && (c.pr.st === 'play' || c.pr.st === 'dead' || c.pr.st === 'spec')) st = 'play';
    if (c.code) sala = c.code;
  }
  return { st, sala };
}
// v163: avatar e banner exclusivos de quem é verificado (chegam no correio; somem se perder o selo)
const VF_ITENS = ['av_verificado', 'bn_verificado'];
// v202: temporada do ranqueado (14 dias) — a mesma conta do jogo. Temporada 13 começou em 05/12/2026 00:00 (Brasília)
const TEMP_EPOCH = Date.UTC(2026, 11, 5, 3),
  TEMP_DUR = 14 * 864e5,
  TEMP_N0 = 13;
const tmpAtual = (t = Date.now()) => (t < TEMP_EPOCH ? TEMP_N0 - 1 : TEMP_N0 + Math.floor((t - TEMP_EPOCH) / TEMP_DUR));
const tmpFim = () => TEMP_EPOCH + (tmpAtual() - TEMP_N0 + 1) * TEMP_DUR;
const VF_KIT = { id: 'vfkit', de: 'WorldBullet', item: { tipo: 'vfkit', msg: '💙 Valeu por ser verificado! Seu avatar, banner e a skin de arma Celestial chegaram. Eles ficam com você enquanto tiver o selo.' } };
// v133: avatar, banner e personagem aparecem para os amigos (só o nome do item, nada pessoal)
const pfCampo = (r, k) => {
  const v = r && r.perfil && typeof r.perfil === 'object' ? r.perfil[k] : r ? r[k] : null; // v141: listas trazem av/bn/ch soltos
  if (typeof v !== 'string' || !/^[a-z0-9_]{1,30}$/.test(v)) return undefined;
  if (VF_ITENS.includes(v) && !((r.vf | 0) > 0)) return undefined; // v163: perdeu o verificado = volta o padrão
  if (k === 'tt') {
    // v202: título da temporada (t4 Diamante, t5 Mestre, t6 Lenda) só de temporada que já acabou
    const m = /^t([4-6])_(\d{1,3})$/.exec(v);
    if (!m || +m[2] >= tmpAtual() || +m[2] < 12) return undefined;
  }
  return v;
};
const publico = (r) => ({ uid: r.uid, nome: r.nome, vf: r.vf | 0, on: !!onlineDe(r.uid), av: pfCampo(r, 'av'), bn: pfCampo(r, 'bn'), ch: pfCampo(r, 'ch'), tt: pfCampo(r, 'tt'), visto: r.visto || null }); // v141: visto = última vez no jogo
// v141: bloqueou? (a lista fica no perfil da pessoa)
const SUG = { rows: null, t: 0, p: null }; // v247: sugestões de amigos (lista guardada por 2 min)
const bloqueou = (a, uid) => !!(a && a.perfil && Array.isArray(a.perfil.bloq) && a.perfil.bloq.includes(uid));
async function minha(r, full) {
  const am = await DB.many(arr(r.amigos)),
    pe = await DB.many(arr(r.pedidos)),
    en = await DB.many(arr(r.enviados));
  const o = {
    uid: r.uid,
    usuario: r.usuario,
    nome: r.nome,
    vf: r.vf | 0,
    admin: !!r.admin,
    acesso: arr(r.acesso),
    caixa: caixaValida(r.caixa), // v169: o que tem mais de 20 dias some
    amigos: am.map((a) => Object.assign(publico(a), { st: (onlineDe(a.uid) || {}).st || null, sala: (onlineDe(a.uid) || {}).sala || null })),
    pedidos: pe.map(publico),
    enviados: en.map(publico),
  };
  o.diamantes = n0(r.diamantes);
  o.likes = n0((r.stats || {}).likes); // v143
  o.nomeTroca = r.admin ? 99 : Math.max(0, 1 - nomeTrocas(r)); // v151
  o.itensPagos = arr(r.itens_pagos);
  o.idade = r.idade || null;
  o.email = mascara(r.email);
  o.emailOk = arr(r.eventos).includes('email_ok'); // v254: e-mail confirmado com código
  o.recupera = MAIL_OK;
  if (r.guilda) {
    try {
      const g = await XB.g.get(r.guilda);
      if (g && cargoDe(g, r.uid)) o.guilda = { id: g.id, nome: g.nome, tag: g.tag, emblema: g.emblema, c: cargoDe(g, r.uid) };
    } catch (e) {}
  }
  if (full) {
    o.perfil = r.perfil || {};
    o.stats = r.stats || {};
  }
  return o;
}
class Erro extends Error {
  constructor(st, msg, extra) {
    super(msg);
    this.st = st;
    this.extra = extra; // v139: dados a mais na resposta (ex.: suspensão da conta)
  }
}
// v129: as roupas saíram do jogo — quem comprou com diamante recebe os diamantes de volta (uma vez)
const ROUPAS_VELHAS = { 'o:elfo': 25, 'o:noel': 30, 'o:deserto': 35, 'o:artico': 40, 'o:ops': 50, 'o:neon': 80, 'o:lenda': 150, 'o:cangaceiro': 350, 'o:samurai': 220, 'o:galaxia': 220, 'o:lava': 220, 'o:carnaval': 120, 'o:fantasma': 120, 'o:pirata': 120, 'o:amazonia': 120 };
async function devolveRoupas(r) {
  if (!r || !arr(r.itens_pagos).some((k) => String(k).startsWith('o:'))) return r;
  try {
    return await filaDm(r.uid, async () => {
      const a = await DB.get(r.uid); // lê de novo dentro da fila
      const ks = arr(a && a.itens_pagos).filter((k) => String(k).startsWith('o:'));
      if (!a || !ks.length) return a || r;
      const volta = ks.reduce((t, k) => t + (ROUPAS_VELHAS[k] || 0), 0);
      const a2 = await DB.update(a.uid, { diamantes: n0(a.diamantes) + volta, itens_pagos: arr(a.itens_pagos).filter((k) => !String(k).startsWith('o:')) });
      console.log('💎 roupas devolvidas', a.uid, ks.join(','), '+' + volta);
      return a2 || a;
    });
  } catch (e) {
    console.warn('devolveRoupas', e.message);
    return r;
  }
}
// v213: troca de personagens (saíram os da Quaternius; entraram Manequim, Ninja e Soldado, grátis).
// Uma vez por conta: moedas de volta pelo correio (comprou com moedas), diamantes de volta (comprou com
// diamante) e +200 diamantes pelo transtorno (contas criadas antes da troca).
const PERS_VELHOS = { q_casual: 800, q_estilo: 800, q_praia: 800, q_fazendeiro: 1200, q_peao: 1200, q_punk: 1500, q_aventureiro: 2000, q_agente: 2500, q_rei: 4000, q_astronauta: 4000, f_casual: 800, f_social: 800, f_executiva: 1200, f_operaria: 1200, f_punk: 1500, f_aventureira: 2000, f_scifi: 2500, f_medieval: 3000, f_bruxa: 4000 };
const TROCA_T = Date.parse('2026-12-09T03:00:00Z'); // conta criada antes disso ganha os 200 diamantes
async function trocaPersonagens(r) {
  if (!r || arr(r.eventos).includes('mig213')) return r;
  try {
    return await filaDm(r.uid, async () => {
      const a = await DB.get(r.uid); // lê de novo dentro da fila (nunca entrega duas vezes)
      if (!a || arr(a.eventos).includes('mig213')) return a || r;
      const pf = a.perfil && typeof a.perfil === 'object' ? a.perfil : {},
        pagosDm = arr(a.itens_pagos).filter((k) => /^ch:[qf]_/.test(String(k))),
        voltaDm = pagosDm.reduce((t, k) => t + ((ITENS_D_VELHOS[k] || [0])[0] | 0), 0),
        moedas = arr(pf.chars).filter((c) => PERS_VELHOS[c] && !pagosDm.includes('ch:' + c)).reduce((t, c) => t + PERS_VELHOS[c], 0),
        cr = Date.parse(a.criado || ''),
        bonus = !(cr >= TROCA_T) ? 200 : 0,
        patch = { eventos: arr(a.eventos).concat('mig213').slice(-200) };
      if (voltaDm || bonus) patch.diamantes = n0(a.diamantes) + voltaDm + bonus;
      if (pagosDm.length) patch.itens_pagos = arr(a.itens_pagos).filter((k) => !/^ch:[qf]_/.test(String(k)));
      if (moedas || voltaDm || bonus) {
        const msg =
          '🔄 Os personagens do jogo mudaram! Entraram o Manequim, o Ninja e o Soldado, grátis pra todo mundo.' +
          (moedas ? ' Aqui estão de volta as ' + moedas + ' moedas dos personagens que você tinha comprado.' : '') +
          (voltaDm ? ' Os ' + voltaDm + ' 💎 dos personagens comprados com diamante já voltaram pra sua conta.' : '') +
          (bonus ? ' E ganhou +200 💎 de presente pelo transtorno!' : '');
        const item = moedas ? { tipo: 'moedas', n: moedas, msg } : { tipo: 'msg', msg };
        patch.caixa = arr(a.caixa).concat(Object.assign({ id: novoId(), de: 'WorldBullet', t: Date.now() }, item)).filter(cxCabe);
      }
      const a2 = await DB.update(a.uid, patch);
      console.log('🔄 troca de personagens', a.uid, 'moedas', moedas, 'dm', voltaDm, 'bônus', bonus);
      return a2 || Object.assign(a, patch);
    });
  } catch (e) {
    console.warn('trocaPersonagens', e.message);
    return r;
  }
}
// v214: emotes antigos saíram (ficaram o Bandeirão e as danças Cavalinho e Hip Hop). Uma vez por conta:
// moedas de volta pelo correio (comprou com moedas) e diamantes de volta (comprou com diamante).
// Os ganhos no Royale/Passe viram os novos no próprio jogo (sem dinheiro).
const EMO_VELHOS = { passinho: 300, ginga: 400, samba: 400, frevo: 700, robo: 300, flexao: 350, biceps: 250, dab: 200, chorar: 200, saltitante: 600 };
async function trocaEmotes(r) {
  if (!r || arr(r.eventos).includes('mig214')) return r;
  try {
    return await filaDm(r.uid, async () => {
      const a = await DB.get(r.uid); // lê de novo dentro da fila (nunca entrega duas vezes)
      if (!a || arr(a.eventos).includes('mig214')) return a || r;
      const pf = a.perfil && typeof a.perfil === 'object' ? a.perfil : {},
        eVelho = (k) => /^e:/.test(String(k)) && EMO_VELHOS[String(k).slice(2)] !== undefined,
        pagosDm = arr(a.itens_pagos).filter(eVelho),
        voltaDm = pagosDm.reduce((t, k) => t + ((ITENS_D_VELHOS[k] || [0])[0] | 0), 0),
        moedas = arr(pf.owned).filter((id) => EMO_VELHOS[id] && !pagosDm.includes('e:' + id)).reduce((t, id) => t + EMO_VELHOS[id], 0),
        patch = { eventos: arr(a.eventos).concat('mig214').slice(-200) };
      if (voltaDm) patch.diamantes = n0(a.diamantes) + voltaDm;
      if (pagosDm.length) patch.itens_pagos = arr(a.itens_pagos).filter((k) => !eVelho(k));
      if (moedas || voltaDm) {
        const msg =
          '🔄 Os emotes mudaram! Agora tem o Bandeirão novo (bandeira do Brasil gigante) e as danças Cavalinho e Hip Hop.' +
          (moedas ? ' Aqui estão de volta as ' + moedas + ' moedas dos emotes que você tinha comprado.' : '') +
          (voltaDm ? ' Os ' + voltaDm + ' 💎 dos emotes comprados com diamante já voltaram pra sua conta.' : '');
        const item = moedas ? { tipo: 'moedas', n: moedas, msg } : { tipo: 'msg', msg };
        patch.caixa = arr(a.caixa).concat(Object.assign({ id: novoId(), de: 'WorldBullet', t: Date.now() }, item)).filter(cxCabe);
      }
      const a2 = await DB.update(a.uid, patch);
      console.log('🔄 troca de emotes', a.uid, 'moedas', moedas, 'dm', voltaDm);
      return a2 || Object.assign(a, patch);
    });
  } catch (e) {
    console.warn('trocaEmotes', e.message);
    return r;
  }
}
// v303: o Bandeirão (bandeira do Brasil) saiu do jogo. Uma vez por conta: quem comprou com diamante recebe os
// 199 💎 de volta; quem tinha de outro jeito (moedas, passe, troca) recebe 3500 moedas no correio.
async function trocaBandeirao(r) {
  if (!r || arr(r.eventos).includes('mig303')) return r;
  try {
    return await filaDm(r.uid, async () => {
      const a = await DB.get(r.uid);
      if (!a || arr(a.eventos).includes('mig303')) return a || r;
      const pf = a.perfil && typeof a.perfil === 'object' ? a.perfil : {},
        pagou = arr(a.itens_pagos).includes('e:bandeirao'),
        tinha = pagou || arr(pf.owned).includes('bandeirao'),
        patch = { eventos: arr(a.eventos).concat('mig303').slice(-200) };
      if (tinha) {
        if (pagou) {
          patch.diamantes = n0(a.diamantes) + 199;
          patch.itens_pagos = arr(a.itens_pagos).filter((k) => k !== 'e:bandeirao');
        }
        const msg = '🔄 O emote Bandeirão saiu do jogo (ficou só o Bandeirão WB). ' + (pagou ? 'Os 199 💎 que você pagou já voltaram pra sua conta.' : 'Aqui estão 3500 moedas pra você trocar por outra coisa.') + ' Tem 5 danças novas na loja de diamantes!';
        patch.caixa = arr(a.caixa).concat(Object.assign({ id: novoId(), de: 'WorldBullet', t: Date.now() }, pagou ? { tipo: 'msg', msg } : { tipo: 'moedas', n: 3500, msg })).filter(cxCabe);
      }
      const a2 = await DB.update(a.uid, patch);
      if (tinha) console.log('🔄 Bandeirão devolvido', a.uid, pagou ? '199 dm' : '3500 moedas');
      return a2 || Object.assign(a, patch);
    });
  } catch (e) {
    console.warn('trocaBandeirao', e.message);
    return r;
  }
}
// v307: os pets antigos saíram (ficou só o Caramelo, de graça). Uma vez por conta: moedas de volta no correio
const PETS_VELHOS = { tatu: 3500, arara: 4500, onca: 6000 };
async function trocaPets(r) {
  if (!r || arr(r.eventos).includes('mig307')) return r;
  try {
    return await filaDm(r.uid, async () => {
      const a = await DB.get(r.uid);
      if (!a || arr(a.eventos).includes('mig307')) return a || r;
      const pf = a.perfil && typeof a.perfil === 'object' ? a.perfil : {},
        moedas = arr(pf.pets).reduce((t, id) => t + (PETS_VELHOS[id] || 0), 0),
        patch = { eventos: arr(a.eventos).concat('mig307').slice(-200) };
      if (moedas) {
        const msg = '🐕 Os pets mudaram: agora o pet do jogo é o Caramelo, de graça pra todo mundo. Aqui estão de volta as ' + moedas + ' moedas dos pets que você tinha comprado.';
        patch.caixa = arr(a.caixa).concat({ id: novoId(), de: 'WorldBullet', t: Date.now(), tipo: 'moedas', n: moedas, msg }).filter(cxCabe);
      }
      const a2 = await DB.update(a.uid, patch);
      if (moedas) console.log('🐕 pets devolvidos', a.uid, moedas);
      return a2 || Object.assign(a, patch);
    });
  } catch (e) {
    console.warn('trocaPets', e.message);
    return r;
  }
}
// v308: ficou só o Luel (de graça, com a habilidade). Uma vez por conta: moedas de volta pelos personagens
// comprados com moedas e os 399 💎 de quem tinha comprado o Kaito/Luel
const PERS_V308 = { m_ch20: 1500, m_ch15: 2500, m_ch18: 3000 };
async function trocaPers308(r) {
  if (!r || arr(r.eventos).includes('mig308')) return r;
  try {
    return await filaDm(r.uid, async () => {
      const a = await DB.get(r.uid);
      if (!a || arr(a.eventos).includes('mig308')) return a || r;
      const pf = a.perfil && typeof a.perfil === 'object' ? a.perfil : {},
        moedas = arr(pf.chars).reduce((t, id) => t + (PERS_V308[id] || 0), 0),
        pagouLuel = arr(a.itens_pagos).includes('ch:m_kaito'),
        patch = { eventos: arr(a.eventos).concat('mig308').slice(-200) };
      if (pagouLuel) {
        patch.diamantes = n0(a.diamantes) + 399;
        patch.itens_pagos = arr(a.itens_pagos).filter((k) => k !== 'ch:m_kaito');
      }
      if (moedas || pagouLuel) {
        const msg = '🌑 Agora só tem o Luel no jogo, de graça pra todo mundo, com a habilidade Domínio do Eclipse. Personagens novos vão chegar!' + (moedas ? ' Aqui estão de volta as ' + moedas + ' moedas dos personagens que você tinha comprado.' : '') + (pagouLuel ? ' Os 399 💎 que você pagou no Luel já voltaram pra sua conta.' : '');
        patch.caixa = arr(a.caixa).concat(Object.assign({ id: novoId(), de: 'WorldBullet', t: Date.now() }, moedas ? { tipo: 'moedas', n: moedas, msg } : { tipo: 'msg', msg })).filter(cxCabe);
      }
      const a2 = await DB.update(a.uid, patch);
      if (moedas || pagouLuel) console.log('🌑 personagens devolvidos', a.uid, moedas, pagouLuel ? '399 dm' : '');
      return a2 || Object.assign(a, patch);
    });
  } catch (e) {
    console.warn('trocaPers308', e.message);
    return r;
  }
}
// a conta ganhou ID novo (6 números)? a sessão com o ID antigo ainda acha ela
async function contaDoToken(uid) {
  let r = await DB.get(uid);
  if (!r && !ID6.test(uid)) r = await DB.byOld(uid);
  return entregaGlobais(await trocaPers308(await trocaPets(await trocaBandeirao(await trocaEmotes(await trocaPersonagens(await devolveRoupas(r))))))); // v132: correio para todos (v213: troca de personagens; v214: troca de emotes)
}
// ---------------- SUSPENSÃO DA CONTA (v139) ----------------
// Fica guardada em "eventos" como 'ban|<até quando>|<motivo>' (até = 0: permanente). Não precisa mudar o banco.
const BAN_MOTIVOS = { trapaca: 'Trapaça', toxico: 'Comportamento tóxico', arquivos: 'Alteração de arquivos/código' };
function banInfo(r) {
  if (!r || !r.banido) return null;
  const e = arr(r.eventos).find((x) => typeof x === 'string' && x.startsWith('ban|'));
  if (!e) return { ate: 0, motivo: '' }; // ban antigo: permanente
  const [, ate, motivo] = e.split('|');
  return { ate: +ate || 0, motivo: BAN_MOTIVOS[motivo] ? motivo : '' };
}
const semBan = (r) => arr(r.eventos).filter((x) => !(typeof x === 'string' && x.startsWith('ban|')));
// se a suspensão já acabou, libera a conta; se não, barra com os dados da suspensão
async function banChk(r) {
  const B = banInfo(r);
  if (!B) return r;
  if (B.ate && B.ate <= Date.now()) {
    const r2 = await DB.update(r.uid, { banido: false, eventos: semBan(r) });
    return r2 || Object.assign(r, { banido: false });
  }
  throw new Erro(403, B.ate ? 'Esta conta está suspensa temporariamente.' : 'Esta conta foi suspensa permanentemente.', { ban: B });
}
// ---------------------------------------------------------------- v301: NÚMEROS DO JOGO (painel do Criador)
// por dia: contas novas (quem), quem jogou (ativos), partidas, vendas. Guarda 40 dias.
const MTR = { m: null, p: null, salvaT: 0 };
const mtrDia = (t) => new Date((t || Date.now()) - 3 * 3600e3).toISOString().slice(0, 10); // horário de Brasília
async function mtrMapa() {
  if (MTR.m) return MTR.m;
  if (!MTR.p)
    MTR.p = XB.c
      .get('metricas')
      .catch(() => null)
      .then((x) => {
        const o = x && typeof x === 'object' && !Array.isArray(x) ? x : {};
        const M = {};
        for (const [d, v] of Object.entries(o)) M[d] = { novos: new Set(arr(v.novos)), ativos: new Set(arr(v.ativos)), partidas: n0(v.partidas), vendas: n0(v.vendas), reais: +v.reais || 0 };
        return (MTR.m = MTR.m || M);
      });
  return MTR.p;
}
function mtrSalva() {
  if (MTR.salvaT) return;
  MTR.salvaT = setTimeout(() => {
    MTR.salvaT = 0;
    const o = {},
      dias = Object.keys(MTR.m || {}).sort().slice(-40);
    for (const d of dias) {
      const v = MTR.m[d];
      o[d] = { novos: [...v.novos], ativos: [...v.ativos], partidas: v.partidas, vendas: v.vendas, reais: Math.round(v.reais * 100) / 100 };
    }
    XB.c.set('metricas', o).catch((e) => console.warn('métricas: não salvou', e.message));
  }, 20e3);
}
async function mtr(campo, uid, n) {
  try {
    const M = await mtrMapa(),
      d = mtrDia(),
      v = M[d] || (M[d] = { novos: new Set(), ativos: new Set(), partidas: 0, vendas: 0, reais: 0 });
    if (campo === 'novo') {
      v.novos.add(uid);
      v.ativos.add(uid);
    } else if (campo === 'ativo') {
      if (v.ativos.has(uid)) return;
      v.ativos.add(uid);
    } else if (campo === 'partidas') v.partidas += n0(n);
    else if (campo === 'venda') {
      v.vendas++;
      v.reais += +n || 0;
    }
    mtrSalva();
  } catch (e) {}
}
async function mtrResumo(nd) {
  const M = await mtrMapa(),
    out = [];
  for (let i = 0; i < nd; i++) {
    const d = mtrDia(Date.now() - i * 864e5),
      v = M[d],
      dm = mtrDia(Date.now() - (i - 1) * 864e5),
      vm = i > 0 ? M[dm] : null;
    let voltou = null;
    if (v && v.novos.size && vm) {
      let k = 0;
      for (const u of v.novos) if (vm.ativos.has(u)) k++;
      voltou = Math.round((k / v.novos.size) * 100);
    }
    out.push({ dia: d, novos: v ? v.novos.size : 0, ativos: v ? v.ativos.size : 0, partidas: v ? v.partidas : 0, vendas: v ? v.vendas : 0, reais: v ? Math.round(v.reais * 100) / 100 : 0, voltou });
  }
  return out;
}
// ---------------------------------------------------------------- v301: CONVITE COM RECOMPENSA
// quem entra com o código de um amigo ganha 2000 moedas na hora; o amigo ganha 50 💎 quando o novato joga 3 partidas.
// só conta nova (até 7 dias e menos de 10 partidas) pode usar código, 1 vez. Quem convida ganha no máximo 20 vezes.
const CONV = { m: null, p: null, salvaT: 0, PREMIO_NOVO: 2000, PREMIO_DM: 50, MAX: 20, PARTIDAS: 3 };
async function convMapa() {
  if (CONV.m) return CONV.m;
  if (!CONV.p)
    CONV.p = XB.c
      .get('convites')
      .catch(() => null)
      .then((x) => (CONV.m = CONV.m || new Map(Object.entries(x && typeof x === 'object' && !Array.isArray(x) ? x : {}))));
  return CONV.p;
}
function convSalva() {
  clearTimeout(CONV.salvaT);
  CONV.salvaT = setTimeout(() => XB.c.set('convites', Object.fromEntries(CONV.m || [])).catch((e) => console.warn('convites: não salvou', e.message)), 1500);
}
async function convPagaSeDer(r, matches) {
  try {
    if (n0(matches) < CONV.PARTIDAS) return;
    const M = await convMapa(),
      c = M.get(r.uid);
    if (!c || c.pago) return;
    c.pago = Date.now();
    convSalva();
    const de = await DB.get(c.de);
    if (!de) return;
    await filaDm(de.uid, async () => {
      const x = await DB.get(de.uid);
      if (x) await DB.update(de.uid, { diamantes: n0(x.diamantes) + CONV.PREMIO_DM });
      return true;
    });
    const de2 = await DB.get(de.uid);
    if (de2) await daPresente(de2, { tipo: 'msg', msg: '🤝 ' + r.nome + ' jogou ' + CONV.PARTIDAS + ' partidas com o seu convite! Você ganhou ' + CONV.PREMIO_DM + ' 💎.' }, 'WorldBullet').catch(() => {});
    avisa(de.uid, { t: 'ct', dm: { n: CONV.PREMIO_DM } });
    console.log('🤝 convite pago', de.uid, '←', r.uid);
  } catch (e) {
    console.warn('convite', e.message);
  }
}
// v302: presente de Natal — o servidor confere a hora (meia-noite do dia 25 em Brasília/Belém = 03:00 UTC)
const NATAL = { ini: +process.env.NATAL_INI || Date.UTC(2026, 11, 25, 3), fim: Date.UTC(2027, 0, 7, 3), dm: 100, moedas: 3000 };
const NTS = { m: null, p: null, q: Promise.resolve(), tr: new Set() };
async function ntMapa() {
  if (NTS.m) return NTS.m;
  if (!NTS.p)
    NTS.p = XB.c
      .get('natal26')
      .catch(() => null)
      .then((x) => (NTS.m = NTS.m || new Map(Object.entries(x && typeof x === 'object' && !Array.isArray(x) ? x : {}))));
  return NTS.p;
}
function ntSalva() {
  NTS.q = NTS.q.then(() => XB.c.set('natal26', Object.fromEntries(NTS.m || [])).catch((e) => console.warn('natal: não salvou', e.message)));
  return NTS.q;
}
// v319: presente da VIRADA — meia-noite do dia 1º em Brasília/Belém = 03:00 UTC; o servidor confere a hora
const VIRADA = { ini: +process.env.VIRADA_INI || Date.UTC(2027, 0, 1, 3), dura: 2 * 864e5, naHora: 30 * 60e3, dm: 27, moedas: 2027 };
VIRADA.fim = VIRADA.ini + VIRADA.dura;
const VRS = { m: null, p: null, q: Promise.resolve(), tr: new Set() };
async function vrMapa() {
  if (VRS.m) return VRS.m;
  if (!VRS.p)
    VRS.p = XB.c
      .get('virada27')
      .catch(() => null)
      .then((x) => (VRS.m = VRS.m || new Map(Object.entries(x && typeof x === 'object' && !Array.isArray(x) ? x : {}))));
  return VRS.p;
}
function vrSalva() {
  VRS.q = VRS.q.then(() => XB.c.set('virada27', Object.fromEntries(VRS.m || [])).catch((e) => console.warn('virada: não salvou', e.message)));
  return VRS.q;
}
// v319: SAÚDE DO JOGO — erros e quedas que os aparelhos mandam sozinhos, já somados
// (não guarda conta, nome nem IP: só o erro, o modelo do aparelho e quantas vezes aconteceu)
const ERR = { m: null, p: null, t: null };
const ERR_TP = { erro: 1, queda: 1, grafico: 1 };
async function errMapa() {
  if (ERR.m) return ERR.m;
  if (!ERR.p)
    ERR.p = XB.c
      .get('erros')
      .catch(() => null)
      .then((x) => {
        const o = obj(x);
        return (ERR.m = ERR.m || { d: obj(o.d), l: new Map(Object.entries(obj(o.l))) });
      });
  return ERR.p;
}
function errSalva() {
  if (ERR.t) return;
  ERR.t = setTimeout(() => {
    ERR.t = null;
    XB.c.set('erros', { d: ERR.m.d, l: Object.fromEntries(ERR.m.l) }).catch((e) => console.warn('erros: não salvou', e.message));
  }, 20e3);
  ERR.t.unref && ERR.t.unref();
}
function errSoma(o, k, max) {
  k = '' + (k || '?');
  const tem = Object.prototype.hasOwnProperty.call(o, k);
  if (k === '__proto__' || (!tem && Object.keys(o).length >= max)) return;
  o[k] = (tem ? n0(o[k]) : 0) + 1;
}
async function quem(b) {
  const T = leTokenS(b.token);
  if (!T) throw new Erro(401, 'Sua sessão expirou. Entre de novo.');
  const r = await contaDoToken(T.u);
  if (!r) throw new Erro(401, 'Conta não encontrada. Entre de novo.');
  const sc = await sessConfere(r.uid, T.s); // v285: uma sessão por conta
  if (sc === 'outro') throw new Erro(401, 'Esta conta foi conectada em outro dispositivo.', { outro: true });
  mtr('ativo', r.uid); // v301: números do jogo
  return banChk(r);
}
async function alvo(uid) {
  if (!okUid(uid)) throw new Erro(400, 'ID inválido (são 6 números).');
  const r = await DB.get(uid);
  if (!r) {
    const sit = await situacaoId(uid);
    const e = new Erro(404, sit.msg);
    e.sit = sit;
    throw e;
  }
  return r;
}
// v158: o que aconteceu com um ID que não tem conta (excluída pelo jogador / nunca existiu)
async function situacaoId(uid) {
  const T = obj(await XB.c.get('excluidas').catch(() => null))[uid];
  if (T) return { status: 'excluida', por: T.por || 'jogador', quando: T.q || null, msg: T.por === 'criador' ? 'Conta excluída pelo Criador.' : 'Conta excluída pelo jogador.' };
  if (PROX_ID == null) await proxId().then(() => PROX_ID--); // descobre o maior ID sem gastar nenhum
  if (ID6.test(uid) && +uid < PROX_ID) return { status: 'excluida', por: '?', quando: null, msg: 'Conta excluída (esse ID já existiu).' };
  return { status: 'nao_existe', msg: 'Nenhum jogador com esse ID (ainda não foi criado).' };
}
async function lapide(uid, nome, por) {
  const T = obj(await XB.c.get('excluidas').catch(() => null));
  T[uid] = { n: nome || '', q: agora(), por };
  const ks = Object.keys(T);
  if (ks.length > 3000) for (const k of ks.slice(0, ks.length - 3000)) delete T[k];
  await XB.c.set('excluidas', T).catch(() => {});
}
const sem = (a, x) => arr(a).filter((y) => y !== x);
const com = (a, x, max) => (arr(a).includes(x) ? arr(a) : arr(a).concat(x).slice(-max));
// v334: correio cheio (50) tira os mais velhos, mas nunca um diamante que ainda não foi coletado
function cxCabe(x, i, L) {
  return !!x && (x.tipo === 'dm' || x.tipo === 'lenda' || i >= L.length - 50);
}
async function daPresente(r, item, de) {
  r = (await DB.get(r.uid).catch(() => null)) || r; // v334: o correio de agora (não o de quando a pessoa entrou)
  const caixa = arr(r.caixa).concat(Object.assign({ id: novoId(), de, t: Date.now() }, item)).filter(cxCabe);
  await DB.update(r.uid, { caixa });
  avisa(r.uid, { t: 'ct' });
}

// ---- anti-trapaça: o servidor confere se os números que o jogo mandou são possíveis ----
// (moedas, partidas, abates, pontos do ranqueado e estrelas do 4v4). O que passar do limite é cortado.
const PRESENTE_MOEDAS = new Map(); // moedas que o Criador deu e ainda não apareceram no salvamento
const PRESENTE_PONTOS = new Map(); // v233: pontos do ranqueado e estrelas do 4v4 que o Criador deu
const n0 = (v) => Math.max(0, Math.floor(+v || 0));
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
function confereStats(old, n, seg, uid) {
  const o = obj(old),
    sus = [];
  n.rk = obj(n.rk);
  n.rk4 = obj(n.rk4);
  const rkO = obj(o.rk),
    r4O = obj(o.rk4),
    maxM = Math.ceil(Math.max(0, seg) / 20) + 3; // no máximo 1 partida a cada 20 s (+ folga)
  const corta = (alvo, k, base, max, nome) => {
    if (n0(alvo[k]) - n0(base) > max) {
      alvo[k] = n0(base) + Math.max(0, max);
      sus.push(nome);
    }
  };
  corta(n, 'matches', o.matches, maxM, 'partidas');
  corta(n.rk, 'm', rkO.m, maxM, 'partidas ranqueadas');
  corta(n.rk4, 'm', r4O.m, maxM, 'partidas 4v4');
  const dm = Math.max(1, n0(n.matches) - n0(o.matches)),
    dr = Math.max(0, n0(n.rk.m) - n0(rkO.m)),
    d4 = Math.max(0, n0(n.rk4.m) - n0(r4O.m));
  const pp = PRESENTE_PONTOS.get(uid) || {};
  PRESENTE_PONTOS.delete(uid);
  corta(n, 'rp', o.rp, dr * 200 + 5 + n0(pp.rp), 'pontos do ranqueado'); // no máximo ~98 RP por partida (196 com pontos em dobro)
  corta(n, 'st4', o.st4, d4 * 4 + n0(pp.st4), 'estrelas do 4v4'); // no máximo 2 estrelas por vitória (4 com estrelas em dobro, v170)
  corta(n, 'kills', o.kills, dm * 40, 'abates');
  corta(n, 'wins', o.wins, dm, 'vitórias');
  const presente = PRESENTE_MOEDAS.get(uid) || 0;
  corta(n, 'coins', o.coins, (6000 + dm * 2500) * fatorMoedas() + presente, 'moedas');
  PRESENTE_MOEDAS.delete(uid);
  for (const x of ptConfere(o, n, uid, presente)) if (!sus.includes(x)) sus.push(x); // v263: só conta o que veio de partida de verdade
  if (n0(n.wins) > n0(n.matches)) n.wins = n0(n.matches);
  n._sus = n0(o._sus) + (sus.length ? 1 : 0);
  if (o._ev) n._ev = o._ev; // quantas vezes já foi cortado (o Criador vê)
  if (sus.length) console.warn('anti-trapaça', uid, sus.join(', '));
  return sus;
}
// ---- v266: LOJA SEGURA ----
// Item da loja que aparece na conta sem as moedas terem saído é tirado de volta.
// (Itens do Royale, passe, eventos e presentes do Criador não entram nessa conta.)
const PRECO = {"artico": 400, "av_aguia": 1600, "av_airdrop": 1500, "av_alien": 800, "av_arara": 700, "av_armas": 1800, "av_as": 850, "av_bala": 1600, "av_booyah": 3000, "av_boto": 1600, "av_caveira": 1400, "av_cobra": 750, "av_coroa": 2800, "av_coroa_fogo": 3000, "av_corvo": 900, "av_curupira": 3000, "av_cyberskull": 3200, "av_diabo": 1500, "av_diamante": 3200, "av_encapuzado": 1500, "av_fantasma": 1400, "av_fenix": 3200, "av_fogo": 1400, "av_futebol": 400, "av_gas": 1600, "av_granada": 850, "av_leao": 2800, "av_lobo": 800, "av_luneta": 1500, "av_mascara": 900, "av_mecha": 1700, "av_militar": 900, "av_mira": 300, "av_molotov": 1600, "av_ninja": 1500, "av_onca": 1500, "av_paraquedas": 900, "av_pororoca": 900, "av_raio": 700, "av_robo": 750, "av_tigre": 1500, "av_tubarao": 800, "av_uivo": 1700, "av_unicornio": 2800, "bandeirao": 3500, "bn_airdrop": 1500, "bn_amazonia": 800, "bn_aurora": 1600, "bn_campeao": 3000, "bn_camuflado": 500, "bn_carbono": 500, "bn_carnaval": 1600, "bn_ceu": 1500, "bn_circuito": 800, "bn_codigo": 1500, "bn_cyber": 3200, "bn_diamante": 3500, "bn_dragao": 3200, "bn_equador": 900, "bn_escudo": 1500, "bn_fogo": 1500, "bn_fortaleza": 1600, "bn_galaxia": 3000, "bn_gelo": 1500, "bn_grafismo": 900, "bn_gramado": 500, "bn_meteoros": 1700, "bn_mira": 3000, "bn_morro": 900, "bn_neon": 1500, "bn_onca": 900, "bn_ouro": 3000, "bn_por_do_sol": 800, "bn_pororoca": 1600, "bn_praia": 800, "bn_relampago": 3000, "bn_samauma": 900, "bn_vulcao": 1600, "bn_zona": 1600, "camo": 200, "carbono": 350, "cavalinho": 1500, "deserto": 350, "doce": 400, "elfo": 250, "hiphop": 1200, "lenda": 1500, "neon": 800, "neve": 300, "noel": 300, "ops": 500, "ouro": 1200, "pc_acai": 500, "pc_arara": 900, "pc_boto": 900, "pc_brasil": 300, "pc_camu": 400, "pc_ceu": 200, "pc_dragao": 1800, "pc_largada": 500, "pc_neon": 2200, "pc_noite": 350, "pc_onca": 700, "pc_raio": 1400, "pc_tucano": 700, "pet_arara": 4500, "pet_onca": 6000, "pet_tatu": 3500, "pg_boto": 5000, "pg_fortaleza": 5000, "pg_gelo": 5000, "pg_jaguar": 3000, "pg_lava": 5000, "pg_orbe": 3000, "pg_serpente": 3000, "pg_tech": 3000, "pgc_brasil": 2000, "pgc_camo": 900, "pgc_chiclete": 1000, "pgc_galaxia": 4000, "pgc_neon": 900, "pgc_ouro": 2500, "pgc_tigre": 1800, "rosa": 700};
Object.assign(PRECO, { r_demonio: 3000, r_peste: 3500, r_oculos: 1500, r_tapa: 1200, r_pirata: 2500, r_bruxa: 2500, r_chifre: 1800, r_aureola: 1800, r_moicano: 1500, c_hair09: 1000, c_hair09b: 1000, c_hair10: 1200, c_hair04: 1200, c_hair06: 1500, c_hair08: 1500, c_hair11: 1500, c_hair05: 1800, c_hair03: 2000, c_hair01: 2000, c_hair02: 2000, c_coque: 2200, c_rabo: 2200, c_gorro: 1200, c_bone: 1500, c_capuz: 2500, c_oculos: 1500, c_fone: 1800, c_barba1: 1500, c_barba2: 1200, c_bigode: 1000, b_couro: 2500, b_tres_az: 1500, b_tres_vi: 1500, b_tres_ro: 1500, b_camiseta: 1500, b_shortpreto: 1800, b_shortjeans: 1800 }); // v310: roupas por moedas
Object.assign(PRECO, { b_t_onca: 3500, b_t_caveira: 3500, b_t_tiedye: 2200, b_cropped: 2000, b_regata: 2500, b_tropical: 3800, b_colegial: 5500, b_c_fogo: 6500, b_c_onca: 3600, b_c_punk: 3400, b_c_tech: 4200, b_c_neve: 2800, b_c_retro: 3200, b_c_patch: 3800, b_basq: 2200, b_s_couro: 2400, b_p_fogo: 6000, b_p_galaxia: 6000, b_p_retro: 3200, b_p_neon: 3000, b_p_combate: 3200, b_chinelo: 1500, b_pantufa: 5500, r_solda: 5000, r_bandana: 3000, r_marajoara: 8000, r_piranha: 4500, r_oculos_cor: 1800, c_abareta: 2800, c_bucket: 2600, c_bucketc: 1800, c_tatico: 7500, c_caipira: 1800, c_cartola: 4000, r_gatinho: 4000, c_boina: 1800, c_flores: 2800, r_chifrao: 8000 }); // v339: leva nova de roupas
const PRESENTE_ITENS = new Map();
const GASTO_PRES = new Map(); // v268: quem acabou de presentear não pode "voltar" as moedas no próximo salvar
const LOJA_FOLGA_DIA = 2500; // valor por dia que pode chegar "de graça" (prêmio de missão, baú etc.)
// v339: roupa de diamante que apareceu no cofre sem ter sido comprada nem ganha sai
function roupaDmTira(r, perfil) {
  if (!perfil || !Array.isArray(perfil.owned)) return [];
  const velho = new Set(arr(obj(r.perfil).owned)),
    pagos = arr(r.itens_pagos),
    pres = PRESENTE_ITENS.get(r.uid) || [],
    tira = perfil.owned.filter((id) => 'r:' + id in ITENS_D && !velho.has(id) && !pagos.includes('r:' + id) && !pres.includes(id) && !rxLivre(id));
  if (tira.length) perfil.owned = perfil.owned.filter((x) => !tira.includes(x));
  return tira;
}
function lojaConfere(r, perfil, n) {
  const tira = [];
  if (!perfil || typeof perfil !== 'object') return tira;
  const o = obj(r.perfil),
    velho = new Set(arr(o.owned).concat(arr(o.pets).map((x) => 'pet_' + x))),
    novo = arr(perfil.owned).concat(arr(perfil.pets).map((x) => 'pet_' + x));
  let ganhou = novo.filter((id) => !velho.has(id) && precoMoedas(id) > 0);
  if (!ganhou.length) return tira;
  const pres = PRESENTE_ITENS.get(r.uid) || [];
  ganhou = ganhou.filter((id) => {
    if (rxLivre(id)) return false; // v340
    const i = pres.indexOf(id);
    if (i < 0) return true;
    pres.splice(i, 1);
    return false;
  });
  if (!ganhou.length) return tira;
  const gasto = Math.max(0, n0(obj(r.stats).coins) - n0(n.coins)),
    valor = ganhou.reduce((t, id) => t + precoMoedas(id), 0);
  let sobra = valor - gasto * 1.7 - 300; // pacote sai mais barato: folga de 70%
  if (sobra <= 0) return tira;
  const bd = Array.isArray(n._bd) ? n._bd : [diaBR(), 0, 0];
  const livre = Math.max(0, LOJA_FOLGA_DIA - n0(bd[3]));
  const usa = Math.min(livre, sobra);
  bd[3] = n0(bd[3]) + usa;
  n._bd = bd;
  sobra -= usa;
  if (sobra <= 0) return tira;
  ganhou.sort((a, b) => precoMoedas(b) - precoMoedas(a)); // tira primeiro os mais caros
  for (const id of ganhou) {
    if (sobra <= 0) break;
    tira.push(id);
    sobra -= precoMoedas(id);
  }
  perfil.owned = arr(perfil.owned).filter((x) => !tira.includes(x));
  if (Array.isArray(perfil.pets)) perfil.pets = perfil.pets.filter((x) => !tira.includes('pet_' + x));
  if (perfil.pet && tira.includes('pet_' + perfil.pet)) perfil.pet = 'capivara';
  return tira;
}

// ---- v266: TORNEIO SEMANAL ----
// Pontos da semana (segunda 00h até domingo 23h59, horário de Brasília), só com progresso conferido:
// vitória 30, abate 5, partida 2. Na virada da semana os 10 primeiros ganham moedas no correio.
const TORNEIO_PREMIO = [5000, 3000, 2000, 1000, 1000, 1000, 1000, 1000, 1000, 1000];
const TOR = { sem: '', pts: {}, ult: [], gp: {}, gult: [], carregou: false, salvaT: 0, virando: false };
const GUERRA_PREMIO = [1500, 1000, 600]; // v268: cada membro das 3 melhores guildas ganha isso
function semanaBR(t) {
  const d = new Date((t || Date.now()) - 3 * 3600e3);
  const dia = (d.getUTCDay() + 6) % 7; // segunda = 0
  d.setUTCDate(d.getUTCDate() - dia);
  return d.toISOString().slice(0, 10);
}
function torneioFim() {
  const ini = Date.parse(semanaBR() + 'T03:00:00Z');
  return ini + 7 * 864e5;
}
async function torneioCarrega() {
  if (TOR.carregou) return;
  TOR.carregou = true;
  try {
    const x = await XB.c.get('torneio');
    if (x && typeof x === 'object') Object.assign(TOR, { sem: x.sem || '', pts: obj(x.pts), ult: arr(x.ult), gp: obj(x.gp), gult: arr(x.gult) });
  } catch (e) {}
  if (!TOR.sem) TOR.sem = semanaBR();
}
function torneioSalva(ja) {
  clearTimeout(TOR.salvaT);
  const vai = () => XB.c.set('torneio', { sem: TOR.sem, pts: TOR.pts, ult: TOR.ult, gp: TOR.gp, gult: TOR.gult }).catch(() => {});
  if (ja) return vai();
  TOR.salvaT = setTimeout(vai, 20000);
}
async function torneioVira() {
  await torneioCarrega();
  const agora = semanaBR();
  if (TOR.sem === agora || TOR.virando) return;
  TOR.virando = true;
  try {
    const top = Object.entries(TOR.pts)
      .map(([uid, v]) => ({ uid, n: v[0], p: v[1] }))
      .filter((x) => x.p > 0)
      .sort((a, b) => b.p - a.p)
      .slice(0, TORNEIO_PREMIO.length);
    const ult = [];
    for (let i = 0; i < top.length; i++) {
      const x = top[i],
        premio = TORNEIO_PREMIO[i];
      ult.push({ n: x.n, p: x.p, premio });
      try {
        const r = await DB.get(x.uid);
        if (r)
          await daPresente(r, { tipo: 'moedas', n: premio, msg: '🏆 Torneio semanal: você ficou em ' + (i + 1) + 'º lugar com ' + x.p + ' pontos! Aqui está o seu prêmio.' }, 'WorldBullet');
      } catch (e) {}
    }
    console.log('🏆 torneio da semana ' + TOR.sem + ' fechado:', ult.map((x) => x.n + ' ' + x.p).join(', '));
    // v268: guerra de guildas — todo membro das 3 melhores guildas ganha moedas
    const gtop = Object.entries(TOR.gp)
      .map(([id, v]) => ({ id, n: v[0], tag: v[1], p: v[2] }))
      .filter((x) => x.p > 0)
      .sort((a, b) => b.p - a.p)
      .slice(0, GUERRA_PREMIO.length);
    const gult = [];
    for (let i = 0; i < gtop.length; i++) {
      const G = gtop[i],
        premio = GUERRA_PREMIO[i];
      gult.push({ n: G.n, tag: G.tag, p: G.p, premio });
      try {
        const g = await XB.g.get(G.id);
        for (const m of arr(g && g.membros)) {
          const r = await DB.get(m.u).catch(() => null);
          if (r) await daPresente(r, { tipo: 'moedas', n: premio, msg: '⚔️ Guerra de guildas: a sua guilda [' + G.tag + '] ficou em ' + (i + 1) + 'º lugar na semana! Prêmio pra todo mundo.' }, 'WorldBullet').catch(() => {});
        }
      } catch (e) {}
    }
    TOR.gult = gult;
    TOR.gp = {};
    TOR.ult = ult;
    TOR.sem = agora;
    TOR.pts = {};
    await torneioSalva(true);
  } finally {
    TOR.virando = false;
  }
}
async function torneioSoma(r, o, n) {
  if (r.admin) return;
  await torneioVira();
  const dk = Math.max(0, n0(n.kills) - n0(o.kills)),
    dw = Math.max(0, n0(n.wins) - n0(o.wins)),
    dm = Math.max(0, n0(n.matches) - n0(o.matches)),
    p = dw * 30 + dk * 5 + dm * 2;
  if (!p) return;
  const v = TOR.pts[r.uid] || [r.nome, 0];
  v[0] = r.nome;
  v[1] += p;
  TOR.pts[r.uid] = v;
  if (r.guilda) {
    // v268: os pontos também vão pra guilda
    try {
      await guildasCache();
      const g = GC.by[r.guilda];
      if (g && arr(g.membros).some((m) => m.u === r.uid)) {
        const gv = TOR.gp[r.guilda] || [g.nome, g.tag, 0];
        gv[0] = g.nome;
        gv[1] = g.tag;
        gv[2] += p;
        TOR.gp[r.guilda] = gv;
      }
    } catch (e) {}
  }
  torneioSalva();
}
setInterval(() => torneioVira().catch(() => {}), 10 * 60e3);

// ---- v283: RANKING SEMANAL DO MODO ZUMBI ----
// Vale a onda mais alta da semana (empate: mais zumbis naquela partida). Só sobe junto com uma
// partida conferida (o número de partidas tem que ter subido no mesmo salvamento).
// Na virada da semana os 10 primeiros ganham moedas no correio.
const ZB_PREMIO = [3000, 2000, 1500, 800, 800, 800, 500, 500, 500, 500];
const ZBR = { sem: '', pts: {}, ult: [], carregou: false, salvaT: 0, virando: false };
async function zbrCarrega() {
  if (ZBR.carregou) return;
  ZBR.carregou = true;
  try {
    const x = await XB.c.get('zumbi');
    if (x && typeof x === 'object') Object.assign(ZBR, { sem: x.sem || '', pts: obj(x.pts), ult: arr(x.ult) });
  } catch (e) {}
  if (!ZBR.sem) ZBR.sem = semanaBR();
}
function zbrSalva(ja) {
  clearTimeout(ZBR.salvaT);
  const vai = () => XB.c.set('zumbi', { sem: ZBR.sem, pts: ZBR.pts, ult: ZBR.ult }).catch(() => {});
  if (ja) return vai();
  ZBR.salvaT = setTimeout(vai, 20000);
}
async function zbrVira() {
  await zbrCarrega();
  const agora = semanaBR();
  if (ZBR.sem === agora || ZBR.virando) return;
  ZBR.virando = true;
  try {
    const top = Object.entries(ZBR.pts)
      .map(([uid, v]) => ({ uid, n: v[0], o: n0(v[1]), a: n0(v[2]) }))
      .filter((x) => x.o > 0)
      .sort((a, b) => b.o - a.o || b.a - a.a)
      .slice(0, ZB_PREMIO.length);
    const ult = [];
    for (let i = 0; i < top.length; i++) {
      const x = top[i],
        premio = ZB_PREMIO[i];
      ult.push({ n: x.n, o: x.o, a: x.a, premio });
      try {
        const r = await DB.get(x.uid);
        if (r) await daPresente(r, { tipo: 'moedas', n: premio, msg: '🧟 Ranking Zumbi: você ficou em ' + (i + 1) + 'º lugar na semana (onda ' + x.o + ')! Aqui está o seu prêmio.' }, 'WorldBullet');
      } catch (e) {}
    }
    console.log('🧟 ranking zumbi da semana ' + ZBR.sem + ' fechado:', ult.map((x) => x.n + ' onda ' + x.o).join(', '));
    ZBR.ult = ult;
    ZBR.sem = agora;
    ZBR.pts = {};
    await zbrSalva(true);
  } finally {
    ZBR.virando = false;
  }
}
async function zbrSoma(r, o, n) {
  if (r.admin) return;
  await zbrVira();
  const z = obj(n.zbSem);
  if (z.sem !== ZBR.sem) return;
  const onda = Math.min(60, Math.floor(n0(z.onda))),
    ab = Math.min(4000, Math.floor(n0(z.ab)));
  if (!onda) return;
  const v = ZBR.pts[r.uid];
  if (v && (onda < n0(v[1]) || (onda === n0(v[1]) && ab <= n0(v[2])))) {
    if (v[0] !== r.nome) {
      v[0] = r.nome;
      zbrSalva();
    }
    return;
  }
  if (n0(n.matches) - n0(o.matches) <= 0) return; // recorde novo só junto com uma partida nova
  ZBR.pts[r.uid] = [r.nome, onda, ab];
  zbrSalva();
}
setInterval(() => zbrVira().catch(() => {}), 10 * 60e3);

// ---- v263: itens exclusivos (o jogo não consegue "se dar" eles) ----
const EXCLUSIVOS = { bandeirao_wb: 'e:bandeirao_wb', av_pioneiro: 'a:av_pioneiro', bn_pioneiro: 'b:bn_pioneiro' }; // v285: prêmios do Desafio do Testador
const TESTE_FIM = Date.parse(envLimpo('TESTE_FIM') || '2027-03-01T03:00:00Z') || Date.parse('2027-03-01T03:00:00Z'),
  TESTE_DIAS = Math.max(1, Math.min(14, +envLimpo('TESTE_DIAS') || 3));
function exclusivosTira(r, perfil) {
  const tira = [];
  if (!perfil || !Array.isArray(perfil.owned)) return tira;
  const pagos = arr(r.itens_pagos);
  for (const id in EXCLUSIVOS) if (perfil.owned.includes(id) && !pagos.includes(EXCLUSIVOS[id])) tira.push(id);
  // v339: camisa, banner e avatar da Lenda só com quem chegou lá
  const ldNao = (id) => LD_ID.test(String(id)) && !pagos.includes(ldKey(id));
  tira.push(...perfil.owned.filter(ldNao));
  for (const k of ['av', 'bn']) if (ldNao(perfil[k])) delete perfil[k];
  if (perfil.roupa && typeof perfil.roupa === 'object') for (const k in perfil.roupa) if (ldNao(perfil.roupa[k])) delete perfil.roupa[k];
  if (tira.length) perfil.owned = perfil.owned.filter((x) => !tira.includes(x));
  return tira;
}
// ---- v339: PRÊMIOS DA LENDA ----
// Chegou em Lenda numa temporada (Battle Royale ou 4v4): camisa, banner e avatar com o número dela, no correio.
// Quem já foi Lenda em temporada passada recebe os dela também (uma vez, pelo que já estava salvo na conta).
// Só o servidor entrega, e o item fica em itens_pagos pra sempre.
const LD_ID = /^(b|bn|av)_ld(br|cs)(\d{1,3})$/,
  ldKey = (id) => ({ b: 'r:', bn: 'b:', av: 'a:' })[String(id).split('_')[0]] + id,
  ldKeys = (m, t) => ['b', 'bn', 'av'].map((k) => ldKey(k + '_ld' + m + t));
// temporadas em que a conta é Lenda. velho = também olha as medalhas e os títulos já guardados
function ldFeitas(r, velho) {
  const st = obj(r.stats),
    at = tmpAtual(),
    L = new Set(),
    poe = (m, t) => +t >= 1 && +t <= at && L.add(m + '|' + +t);
  if (n0(st.tmp) === at && st.rpEsc === 2) {
    if (n0(st.rp) >= 3800) poe('br', at);
    if (n0(st.st4) >= 127) poe('cs', at);
  }
  if (velho) {
    const M = obj(st.med);
    for (const t in M) {
      if (!/^\d{1,3}$/.test(t)) continue;
      if (n0(obj(M[t]).br) >= 6) poe('br', t);
      if (n0(obj(M[t]).cs) >= 6) poe('cs', t);
    }
    for (const tt of arr(obj(r.perfil).titulos)) {
      const m = /^t6_(\d{1,3})$/.exec(String(tt));
      if (m) poe('br', m[1]);
    }
  }
  return [...L].map((x) => x.split('|')).sort((a, c) => a[1] - c[1]);
}
const ldFalta = (r, L) => L.filter(([m, t]) => !arr(r.itens_pagos).includes(ldKeys(m, t)[1]) && !arr(r.eventos).includes('ld|' + m + '|' + t) && !arr(r.caixa).some((x) => x && x.tipo === 'lenda' && x.m === m && +x.tp === +t));
// r = a conta como estava guardada; novo = números que acabaram de ser conferidos
async function ldDa(r, novo) {
  const uid = r.uid,
    velho = !arr(r.eventos).includes('ld0'),
    F = ldFeitas(r, velho).concat(novo ? ldFeitas({ stats: novo }) : []);
  if (!velho && !ldFalta(r, F).length) return;
  await filaDm(uid, async () => {
    const a = await DB.get(uid);
    if (!a) return;
    const vistos = new Set(),
      L = ldFalta(a, F).filter(([m, t]) => !vistos.has(m + t) && vistos.add(m + t)),
      ev = arr(a.eventos).concat(arr(a.eventos).includes('ld0') ? [] : ['ld0'], L.map(([m, t]) => 'ld|' + m + '|' + t));
    if (ev.length === arr(a.eventos).length) return;
    const patch = { eventos: ev };
    if (L.length)
      patch.caixa = arr(a.caixa)
        .concat(L.map(([m, t]) => ({ id: novoId(), de: 'WorldBullet', t: Date.now(), tipo: 'lenda', m, tp: +t, msg: 'Você chegou em Lenda no ' + (m === 'br' ? 'Battle Royale' : '4v4') + ' na temporada ' + t + '. A camisa, o banner e o avatar dela são seus pra sempre.' })))
        .filter(cxCabe);
    await DB.update(uid, patch);
    if (L.length) {
      avisa(uid, { t: 'ct' });
      console.log('🔥 Lenda', uid, a.nome, L.map((x) => x.join(' T')).join(', '));
    }
  });
}
// ---- v263: PROVA DE PARTIDA ----
// O jogo avisa o servidor na hora que a partida começa (uma "ficha"). Partidas, abates, vitórias e
// moedas de partida só sobem se tiver ficha, e cada ficha vale no máximo o que dá pra ganhar naquele
// tempo de jogo. Sem ficha (servidor reiniciou, internet caiu) tem uma folga: 1 partida a cada 20 min.
// Moedas que não são de partida (missões, baú, passe, eventos) têm um teto por dia.
const PT = new Map(); // uid -> { tk: [{ t0, t1, m, k, c, w }], fo: { t, m, k, c, w } }
const PT_JANELA = 3 * 3600e3,
  PT_ENTRE = 35e3, // uma partida nova no máximo a cada 35 s
  PT_FOLGA = { m: 1, k: 25, c: 1200, w: 1 }, // uma partida "sem ficha" a cada 20 min (guarda até 2)
  PT_EXTRA_DIA = 30000, // moedas que não são de partida, por dia
  PT_PARTIDA_DIA = 60000; // moedas de partida, por dia (ninguém joga tanto assim)
const diaBR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
function ptDe(uid) {
  let p = PT.get(uid);
  if (!p) PT.set(uid, (p = { tk: [], fo: { t: Date.now(), m: 2, k: 2, c: 2, w: 2 } }));
  return p;
}
function ptCap(x, now) {
  const dur = Math.min(900, ((x.t1 || now) - x.t0) / 1000);
  return { m: 1, k: Math.min(40, 3 + Math.floor(dur / 5)), c: Math.min(2000, 100 + Math.floor(dur * 4)), w: dur >= 45 ? 1 : 0 };
}
function ptFicha(uid) {
  const p = ptDe(uid),
    now = Date.now(),
    ult = p.tk[p.tk.length - 1];
  if (ult && now - ult.t0 < PT_ENTRE) return false;
  if (ult && !ult.t1) ult.t1 = now;
  p.tk.push({ t0: now, t1: 0, m: 0, k: 0, c: 0, w: 0 });
  p.tk = p.tk.filter((x) => now - x.t0 < PT_JANELA).slice(-40);
  if (PT.size > 20000) PT.delete(PT.keys().next().value);
  return true;
}
// gasta "quer" do campo f: primeiro das fichas, depois da folga. Devolve o que sobrou sem cobertura.
function ptGasta(uid, f, quer, mult) {
  if (!(quer > 0)) return 0;
  const p = ptDe(uid),
    now = Date.now();
  for (const x of p.tk) {
    if (now - x.t0 >= PT_JANELA) continue;
    const livre = ptCap(x, now)[f] * mult - x[f];
    if (livre <= 0) continue;
    const tira = Math.min(livre, quer);
    x[f] += tira;
    quer -= tira;
    if (quer <= 0) return 0;
  }
  const fo = p.fo;
  if (fo.t !== now) {
    const add = (now - fo.t) / 1200e3;
    for (const k of ['m', 'k', 'c', 'w']) fo[k] = Math.min(2, fo[k] + add);
    fo.t = now;
  }
  const un = PT_FOLGA[f] * mult,
    tira = Math.min(quer, Math.floor(fo[f] * un));
  fo[f] -= tira / un;
  return quer - tira;
}
function ptConfere(o, n, uid, presente) {
  const sus = [],
    fator = fatorMoedas();
  const sobe = (k) => n0(n[k]) - n0(o[k]);
  // partidas (as do ranqueado e do 4v4 estão dentro delas)
  const dm = sobe('matches'),
    semM = ptGasta(uid, 'm', dm, 1);
  if (semM > 0) {
    n.matches = n0(o.matches) + (dm - semM);
    sus.push('partidas sem prova');
  }
  const okM = Math.max(0, n0(n.matches) - n0(o.matches)),
    rkO = obj(o.rk),
    r4O = obj(o.rk4);
  if (n0(n.rk.m) - n0(rkO.m) > okM) n.rk.m = n0(rkO.m) + okM;
  if (n0(n.rk4.m) - n0(r4O.m) > okM) n.rk4.m = n0(r4O.m) + okM;
  // abates e vitórias
  const dk = sobe('kills'),
    semK = ptGasta(uid, 'k', dk, 1);
  if (semK > 0) {
    n.kills = n0(o.kills) + (dk - semK);
    sus.push('abates sem prova');
  }
  const dw = sobe('wins'),
    semW = ptGasta(uid, 'w', dw, 1);
  if (semW > 0) {
    n.wins = n0(o.wins) + (dw - semW);
    sus.push('vitórias sem prova');
  }
  // moedas: presente do Criador > moedas de partida (fichas) > teto do dia pras outras
  const hoje = diaBR(),
    bd = Array.isArray(o._bd) && o._bd[0] === hoje ? [hoje, n0(o._bd[1]), n0(o._bd[2])] : [hoje, 0, 0];
  let dc = sobe('coins') - presente;
  if (dc > 0) {
    const tetoP = Math.max(0, PT_PARTIDA_DIA * fator - bd[2]),
      queroP = Math.min(dc, tetoP),
      semP = ptGasta(uid, 'c', queroP, fator),
      deP = queroP - semP;
    bd[2] += deP;
    dc -= deP;
    const deX = Math.min(dc, Math.max(0, PT_EXTRA_DIA * fator - bd[1]));
    bd[1] += deX;
    dc -= deX;
    if (dc > 0) {
      n.coins = n0(n.coins) - dc;
      sus.push('moedas demais');
    }
  }
  n._bd = bd;
  if (n0(n.wins) > n0(n.matches)) n.wins = n0(n.matches);
  return sus;
}

// conta nova que já traz progresso de convidado: números precisam bater com as partidas jogadas
function confereNovo(st) {
  st.rk = obj(st.rk);
  st.rk4 = obj(st.rk4);
  const m = Math.min(n0(st.matches), 300); // v263: progresso de convidado tem limite
  st.matches = m;
  if (n0(st.rk.m) > m) st.rk.m = m;
  if (n0(st.rk4.m) > m) st.rk4.m = m;
  st.rp = Math.min(n0(st.rp), n0(st.rk.m) * 100);
  st.st4 = Math.min(n0(st.st4), n0(st.rk4.m) * 4);
  st.kills = Math.min(n0(st.kills), m * 40);
  st.wins = Math.min(n0(st.wins), m);
  st.coins = Math.min(n0(st.coins), 10000 + m * 300);
  st._sus = 0;
  st._bd = [diaBR(), 0, 0];
  return st;
}

// =====================================================================
//  LOJA DE DIAMANTES 💎 — Pix e cartão pelo Mercado Pago
//  Os diamantes ficam SÓ no servidor: só entram depois que o Mercado Pago
//  confirma o pagamento, e só saem quando a pessoa compra um item escolhido.
//  (Nada aleatório com diamante: o Royale continua só com moedas ganhas jogando.)
// =====================================================================
const MP_TOKEN = envLimpo('MP_TOKEN'),
  MP_API = (envLimpo('MP_API') || 'https://api.mercadopago.com').replace(/\/+$/, ''),
  MP_OK = !!MP_TOKEN,
  SITE_URL = envLimpo('SITE_URL').replace(/\/+$/, '');
// pacotes à venda (mude os preços aqui se quiser)
const PACOTES = [
  { id: 'd100', d: 100, bonus: 0, preco: 2.99 },
  { id: 'd310', d: 300, bonus: 10, preco: 7.99 },
  { id: 'd520', d: 500, bonus: 20, preco: 12.99 },
  { id: 'd1060', d: 1000, bonus: 60, preco: 24.99 },
  { id: 'd2180', d: 2000, bonus: 180, preco: 49.99 },
];
// itens que dá para comprar com diamantes (escolhe e sabe o que leva) — [preço em 💎, nome]
const ITENS_D = {
  'ch:q_casual': [80, 'Casual'],
  'ch:q_estilo': [80, 'Estiloso'],
  'ch:q_praia': [80, 'Praiano'],
  'ch:q_fazendeiro': [120, 'Fazendeiro'],
  'ch:q_peao': [120, 'Peão de Obra'],
  'ch:q_punk': [150, 'Punk'],
  'ch:q_aventureiro': [200, 'Aventureiro'],
  'ch:q_agente': [250, 'Agente'],
  'ch:q_rei': [400, 'Rei'],
  'ch:q_astronauta': [400, 'Astronauta'],
  'ch:f_casual': [80, 'Descolada'],
  'ch:f_social': [80, 'Social'],
  'ch:f_executiva': [120, 'Executiva'],
  'ch:f_operaria': [120, 'Operária'],
  'ch:f_punk': [150, 'Roqueira'],
  'ch:f_aventureira': [200, 'Aventureira'],
  'ch:f_scifi': [250, 'Sci-Fi'],
  'ch:f_medieval': [300, 'Medieval'],
  'ch:f_bruxa': [400, 'Bruxa'],
  'g:camo': [20, "Camuflada"],
  'g:carbono': [35, "Carbono"],
  'g:neve': [30, "Neve"],
  'g:doce': [40, "Doce de Natal"],
  'g:rosa': [70, "Neon Rosa"],
  'g:ouro': [120, "Ouro"],
  'g:dragao': [350, "Dragão"],
  'g:arcoiris': [350, "Arco-íris"],
  'g:nebulosa': [220, "Nebulosa"],
  'g:magma': [220, "Magma"],
  'g:cromo': [220, "Cromo"],
  'g:gelo': [120, "Gelo"],
  'g:tigre': [120, "Tigre"],
  'g:esmeralda': [120, "Esmeralda"],
  'p:pc_ceu': [20, "Céu"],
  'p:pc_brasil': [30, "Brasil"],
  'p:pc_noite': [35, "Noite"],
  'p:pc_galaxia': [120, "Galáxia"],
  'p:pc_fogo': [220, "Fogo"],
  'p:pc_ouro': [220, "Ouro"],
  'p:pc_arcoiris': [350, "Arco-íris"],
  'e:dab': [20, 'Dab'],
  'e:chorar': [20, 'Chorão'],
  'e:biceps': [25, 'Marombeiro'],
  'e:passinho': [30, 'Passinho'],
  'e:robo': [30, 'Robô'],
  'e:flexao': [35, 'Flexão'],
  'e:ginga': [40, 'Ginga de Capoeira'],
  'e:samba': [40, 'Samba no Pé'],
  'e:frevo': [70, 'Frevo'],
  'e:bandeirao': [199, 'Bandeirão'], // v160: emote lendário
  // v185: skins de arma exclusivas da loja de diamantes
  'g:g_escamas': [249, 'Escamas'],
  'g:g_hacker': [299, 'Hacker'],
  'g:g_favo': [349, 'Favo de Ouro'],
  // v213: emotes de dança do Mixamo
  'e:cavalinho': [60, 'Dança do Cavalinho'],
  'e:hiphop': [50, 'Hip Hop'],
  // v214: skins de parede de gel lendárias (fixas na loja de diamantes)
  'w:pg_gelo': [249, 'Tempestade de Gelo'],
  'w:pg_lava': [249, 'Lava do Dragão'],
  'w:pg_fortaleza': [249, 'Fortaleza Real'],
  'w:pg_boto': [249, 'Boto Rosa'],
  // v296: personagem com habilidade (compra só no app da Play Store)
  // v303: danças novas do Mixamo (só na loja de diamantes)
  'e:uprock': [299, 'Uprock'],
  'e:flair': [299, 'Giro de Break'],
  'e:silly': [299, 'Dança Maluca'],
  'e:silly2': [299, 'Requebra Maluco'],
  'e:zumbi': [299, 'Dança Zumbi'],
  // v310: roupas (máscaras que tampam a cabeça e a de LED)
  'r:r_abobora': [99, 'Abóbora Assustadora'],
  'r:r_led': [99, 'Máscara de LED'],
  'r:r_alpaca': [99, 'Cabeça de Alpaca'],
  'r:c_hair07': [99, 'Dreads'],
  'r:c_cowboy': [99, 'Chapéu de Cowboy'],
  'r:c_visor': [99, 'Visor Futurista'],
  // v339
  'r:b_m_fogo': [99, 'Moletom Labareda'],
  'r:b_m_galaxia': [99, 'Moletom Galáxia'],
  'r:b_jcouro': [99, 'Jaqueta de Couro Caveira'],
  'r:b_puffer': [99, 'Puffer Holográfica'],
  'r:b_p_ouro': [99, 'Tênis de Ouro'],
  'r:r_onca': [99, 'Máscara de Onça'],
  'r:r_oncapreta': [99, 'Onça-Preta'],
  'r:r_cavfogo': [99, 'Caveira Flamejante'],
  'r:r_raposa': [99, 'Raposa Branca'],
  'r:r_toxico': [99, 'Respirador Tóxico'],
  'r:c_coroa': [99, 'Coroa do Rei'],
  'r:c_viking': [99, 'Elmo Viking'],
  'r:c_capivara': [99, 'Capivara na Cabeça'],
  'r:c_hair_fogo': [99, 'Cabelo em Chamas'],
  'r:b_fshirt': [99, 'Camisão Rosé'],
};
const SO_APP = new Set(['ch:m_kaito']);
// v213: os personagens antigos (Quaternius) saíram do jogo: saem da loja, mas o preço fica guardado pra devolver
const ITENS_D_VELHOS = {};
for (const k of Object.keys(ITENS_D)) if (/^ch:[qf]_/.test(k) || (/^e:/.test(k) && !['e:cavalinho', 'e:hiphop', 'e:uprock', 'e:flair', 'e:silly', 'e:silly2', 'e:zumbi'].includes(k))) { // v214: emotes antigos também (v303: + Bandeirão)
  ITENS_D_VELHOS[k] = ITENS_D[k];
  delete ITENS_D[k];
}
const pacoteDe = (id) => PACOTES.find((p) => p.id === id);
// v203: itens que o Criador LANÇA na loja de diamantes pelo Painel (skins de parede, avatares, banners...)
// ficam na config 'loja_extra' como { 'cat:id': [preço, nome] } e somam com os fixos de cima
const LOJA_CATS = ['ch', 'g', 'p', 'e', 'a', 'b', 'w', 'r', 'l', 'i']; // v340: l = caixa de loot, i = animação de entrada
const LJX = { t: 0, v: null };
async function lojaExtra(forca) {
  if (forca || !LJX.v || Date.now() - LJX.t > 20e3) {
    try {
      const v = await XB.c.get('loja_extra');
      LJX.v = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) {
      if (!LJX.v) LJX.v = {};
    }
    LJX.t = Date.now();
  }
  return LJX.v;
}
async function lojaItens() {
  return Object.assign({}, ITENS_D, await lojaExtra());
}
// v327: SKINS POR ARMA — as novas chegam guardadas e o Criador escolhe no Painel onde cada uma entra.
// config 'skins_arma' = { on: { id: { o: onde, d: detalhe, n: preço ou meta, ini, ate, nome } }, ja: [ids que já saíram um dia] }
// v338: os conjuntos de roupa (k_ronin, k_neon...) entram pelo mesmo Painel das skins de arma
const SKIN_ID = /^(?:(?:ar|smg|pt|sg|sr)\d_[a-z0-9]{2,20}|(?:k|lt|en)_[a-z0-9]{3,16})$/; // v340: lt_ = caixa de loot, en_ = animação de entrada
const skCat = (id) => ({ k: 'r', lt: 'l', en: 'i' })[id.split('_')[0]] || 'g'; // g = skin de arma, r = roupa
const skKey = (id) => skCat(id) + ':' + id;
// 'g:ar1_carcara' ou 'r:k_ronin' -> o id (vazio se não for skin)
const skDe = (k) => {
  const t = String(k),
    id = t.slice(2);
  return t[1] === ':' && SKIN_ID.test(id) && skKey(id) === t ? id : '';
};
const SKC = { t: 0, v: null };
async function skinsCfg(forca) {
  if (forca || !SKC.v || Date.now() - SKC.t > 20e3) {
    try {
      const v = await XB.c.get('skins_arma');
      SKC.v = { on: obj(obj(v).on), ja: arr(obj(v).ja) };
      SKC.t = Date.now();
    } catch (e) {
      if (forca) throw e; // vai gravar por cima: sem ler o que já tem, não mexe
      if (SKC.v) SKC.t = Date.now() - 15e3; // banco fora: usa o que tem e tenta de novo daqui a pouco
    }
  }
  return SKC.v || { on: {}, ja: [] }; // (sem guardar o vazio: skinsTira não tira nada enquanto não souber a lista)
}
async function skinsSalva(v) {
  await XB.c.set('skins_arma', v);
  SKC.v = v;
  SKC.t = Date.now();
}
// o mapa que vai pro jogo: { id: [onde, detalhe, preço ou meta, até quando, nome, começou] }
async function skinsPub() {
  const M = {},
    now = Date.now(),
    c = await skinsCfg();
  for (const id in c.on) {
    const x = c.on[id];
    if (x && x.o === 'feira') continue; // vem da lista de Feirões, logo abaixo
    if (x && (!x.ate || x.ate > now)) M[id] = [x.o, x.d || '', n0(x.n), n0(x.ate), x.nome || '', Math.floor(n0(x.ini) / 1000)];
  }
  const X = await lojaExtra();
  for (const k in X) if (skDe(k)) M[skDe(k)] = ['dm', '', n0(X[k][0]), 0, '', 0];
  const RA = await recargaAtual().catch(() => null);
  if (RA && RA.ativo) for (const t of arr(RA.ev.tiers)) if (skDe(t.k)) M[skDe(t.k)] = ['recarga', RA.ev.id, n0(t.n), RA.ev.fim, RA.ev.nome, 0];
  for (const e of await eventosAtivos()) if (e.tipo === 'presente' && e.item && skDe(e.item.cat + ':' + e.item.id)) M[e.item.id] = ['presente', e.id, 0, e.fim, e.nome, 0];
  for (const e of await feirasNoAr()) for (const q of arr(e.itens)) if (skDe(q[0])) M[skDe(q[0])] = ['feira', e.id, 0, e.fim, e.nome, Math.floor(n0(e.ini) / 1000)];
  for (const e of await royalesNoAr()) for (const q of arr(e.itens)) if (skDe(q[0])) M[skDe(q[0])] = ['royale', 'x:' + e.id, 0, e.fim, e.nome, Math.floor(n0(e.ini) / 1000)]; // v340
  return M;
}
// skin que ainda está guardada não entra na conta sozinha (só se o Criador mandou, ou se ela já saiu um dia)
// v334: skins de arma que só saem por nível (quem coletou o prêmio do 70, do 90 ou do 100 fica com ela)
const SKIN_NV = { ar2_sentinela: 70, sr2_soberana: 90, ar1_centenaria: 100 };
function skinsTira(r, perfil, stats) {
  const nvT = arr(obj(stats).nvT);
  const c = SKC.v;
  if (!c || !perfil || !Array.isArray(perfil.owned)) return [];
  const velho = new Set(arr(obj(r.perfil).owned)),
    pagos = arr(r.itens_pagos),
    pres = PRESENTE_ITENS.get(r.uid) || [];
  const tira = perfil.owned.filter((id) => typeof id === 'string' && SKIN_ID.test(id) && !velho.has(id) && !c.on[id] && !c.ja.includes(id) && !pagos.includes(skKey(id)) && !pres.includes(id) && !(SKIN_NV[id] && nvT.includes(SKIN_NV[id])));
  if (tira.length) perfil.owned = perfil.owned.filter((x) => !tira.includes(x));
  return tira;
}
// ---------- v328: FEIRÃO (escolhe 1 de 3, o preço sobe a cada compra) ----------
// config 'feiras' = [{ id, nome, ini, fim, moeda: 'c' moedas | 'd' diamantes, p0, cor, itens: [['g:ar1_carcara', nome], ['s:20'] selos, ['f:5'] fichas, ['m:400'] moedas] }]
// O jogador vê o item antes de pagar: nada é surpresa. Com diamante, quem confere tudo é o servidor.
// A conta da banca é a mesma do jogo (ry_dados.js): mudou lá, muda aqui.
const FEI = { t: 0, v: null };
const FE_MULT = [1, 1.5, 2.2, 3, 4, 5.2, 6.6, 8.2, 10, 12],
  FE_PRINC = 4,
  FE_EXTRA = ['s:30', 'f:10', 'm:800', 's:20', 'f:5', 'm:400', 's:10', 'f:3', 'm:200'],
  FE_COR = ['#ff9d3a', '#3ad0b8', '#ff6a8a', '#8f7bff', '#ffd23c'];
async function feiras(forca) {
  if (forca || !FEI.v || Date.now() - FEI.t > 20e3) {
    try {
      FEI.v = arr(await XB.c.get('feiras'));
      FEI.t = Date.now();
    } catch (e) {
      if (forca) throw e;
      if (FEI.v) FEI.t = Date.now() - 15e3;
    }
  }
  return FEI.v || [];
}
const feirasNoAr = async () => (await feiras()).filter((e) => e && arr(e.itens).length > 2 && e.fim > Date.now());
const fePreco = (ev, n) => {
  const v = ev.p0 * FE_MULT[Math.min(9, Math.max(0, n))];
  return ev.moeda === 'd' ? Math.max(1, Math.round(v)) : Math.max(10, Math.round(v / 10) * 10);
};
function feSorte(txt) {
  let h = 2166136261;
  for (let i = 0; i < txt.length; i++) h = Math.imul(h ^ txt.charCodeAt(i), 16777619) >>> 0;
  return () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const feOrd = (ev, uid, n, i) => feSorte(ev.id + uid + n + '#' + i)();
function feBanca(ev, uid, foi) {
  const sobra = ev.itens.map((_, i) => i).filter((i) => !foi.includes(i));
  if (sobra.length <= 3) return sobra;
  const n = foi.length,
    r = feSorte(ev.id + '|' + uid + '|' + n),
    L = [];
  if (n >= FE_PRINC && sobra.includes(0)) L.push(0);
  while (L.length < 3) {
    const C = sobra.filter((i) => !L.includes(i) && (i > 0 || n >= 1)),
      P = C.map((i) => (i ? 1 : 0.3)),
      T = P.reduce((a, b) => a + b, 0);
    let x = r() * T,
      j = 0;
    while (j < C.length - 1 && (x -= P[j]) > 0) j++;
    L.push(C[j]);
  }
  return L.sort((a, b) => feOrd(ev, uid, n, a) - feOrd(ev, uid, n, b));
}
// o que a pessoa já comprou neste Feirão (fica em itens_pagos como 'fe:<id>:<item>') e o que ela já tinha
function feEstado(ev, r) {
  const P = arr(r.itens_pagos).map(String),
    own = new Set(arr(obj(r.perfil).owned).map(String)),
    c = P.map((k) => k.split(':')).filter((q) => q[0] === 'fe' && q[1] === ev.id).map((q) => +q[2]),
    ja = ev.itens.map((_, i) => i).filter((i) => {
      const k = String(ev.itens[i][0]);
      return !c.includes(i) && !/^[msf]:/.test(k) && (P.includes(k) || own.has(k.slice(k.indexOf(':') + 1)));
    });
  return { c, ja, banca: feBanca(ev, r.uid, c.concat(ja)), preco: fePreco(ev, c.length) };
}
// ---------- v340: ROYALE PRÓPRIO (o Criador monta no Painel: um prêmio principal de qualquer tipo e até 11 outros) ----------
// config 'royales' = [{ id, nome, ini, fim, moeda: 'c' moedas | 'd' diamantes, p1, gar, cor, cen, itens: [['l:lt_ovo', nome, raridade], ...] }]
// itens[0] é o principal. Com moedas as cartas são sorteadas no jogo, como nos outros Royales.
// Com DIAMANTES nada é sorteado na hora da compra: cada pessoa tem uma fila fixa, que o jogo mostra inteira,
// com a carta exata do principal (o ECA Digital, Lei 15.211/2025, proíbe surpresa paga em jogo que menor joga).
const RXC = { t: 0, v: null };
const RX_MESA = 8,
  RX_SOLTO = 'csfxq', // tipos que não são item: moedas, selos, fichas, cartão de XP, cartão de pontos
  RX_JA = { l: 60, e: 25, r: 12 }, // a pessoa já tem o item: a carta vira estes selos
  RX_RECHEIO = [['c', 200, 'c'], ['c', 300, 'c'], ['c', 400, 'c'], ['c', 800, 'r'], ['f', 3, 'c'], ['f', 4, 'c'], ['f', 6, 'r'], ['s', 5, 'c'], ['s', 8, 'c'], ['s', 12, 'r'], ['x', 1, 'r'], ['q', 1, 'r']],
  RX_CEN = ['ouro', 'armas', 'gelo', 'anonovo', 'espaco', 'vulcao', 'selva', 'mar', 'neon', 'deserto', 'cemiterio', 'nuvens'];
async function royales(forca) {
  if (forca || !RXC.v || Date.now() - RXC.t > 20e3) {
    try {
      RXC.v = arr(await XB.c.get('royales'));
      RXC.t = Date.now();
    } catch (e) {
      if (forca) throw e;
      if (RXC.v) RXC.t = Date.now() - 15e3;
    }
  }
  return RXC.v || [];
}
async function royalesSalva(L) {
  await XB.c.set('royales', L);
  RXC.v = L;
  RXC.t = Date.now();
}
const royalesNoAr = async () => (await royales()).filter((e) => e && arr(e.itens).length && e.fim > Date.now());
// item que sai (ou saiu há pouco) num Royale de moedas não conta como "apareceu do nada" no cofre
const rxLivre = (id) => arr(RXC.v).some((e) => e && e.moeda !== 'd' && arr(e.itens).some((q) => String(q[0]).slice(2) === id));
// a fila de cartas da pessoa num Royale de diamantes: sempre a mesma
function rxFila(ev, uid) {
  const r = feSorte(ev.id + '|' + uid),
    n = Math.max(2, Math.ceil(ev.gar * (0.5 + 0.5 * r()))), // quantas cartas a pessoa leva até pegar o principal
    P = n + RX_MESA - 2,
    F = new Array(P + 10).fill(null);
  F[P] = 0;
  for (let i = 1; i < ev.itens.length; i++) {
    let k = i === 1 ? Math.floor(r() * RX_MESA) : Math.floor(r() * F.length);
    while (F[k] !== null) k = (k + 1) % F.length;
    F[k] = i;
  }
  let u = '',
    saco = [];
  return F.map((i) => {
    if (i !== null) {
      const [k, , rar] = ev.itens[i];
      return [String(k).split(':')[0], String(k).split(':')[1], rar || 'r'];
    }
    if (!saco.length) saco = RX_RECHEIO.slice(); // tira de um saco sem repor: as cartas saem variadas
    let j = Math.floor(r() * saco.length);
    if (saco[j][0] === u) j = Math.max(0, saco.findIndex((q) => q[0] !== u));
    const q = saco.splice(j, 1)[0];
    u = q[0];
    return q;
  });
}
// o que a pessoa já levou fica em itens_pagos como 'ry:<id>:0.3.4' (e os itens, como qualquer compra)
function rxEstado(ev, r) {
  const P = arr(r.itens_pagos).map(String),
    own = new Set(arr(obj(r.perfil).owned).map(String)),
    m = P.find((k) => k.startsWith('ry:' + ev.id + ':')),
    c = m ? m.split(':')[2].split('.').filter((x) => x !== '').map(Number) : [],
    fila = rxFila(ev, r.uid).map((q, i) => (!c.includes(i) && !RX_SOLTO.includes(q[0]) && (P.includes(q[0] + ':' + q[1]) || own.has(q[1])) ? ['s', RX_JA[q[2]] || 12, q[2]] : q)),
    mesa = [];
  for (let i = 0; i < fila.length && mesa.length < RX_MESA; i++) if (!c.includes(i)) mesa.push(i);
  return { c, fila, mesa, p1: ev.p1, todas: Math.max(1, Math.round(mesa.length * ev.p1 * 0.9)) };
}
const precoMoedas = (id) => PRECO[id] || (SKC.v && SKC.v.on[id] && SKC.v.on[id].o === 'moedas' ? n0(SKC.v.on[id].n) : 0);
// v213: AVISO NO LOBBY (o Criador escreve no Painel; aparece pra todo mundo no quadradinho do lobby)
const AVL = { t: 0, v: null };
async function avisoLobby(forca) {
  if (forca || Date.now() - AVL.t > 20e3) {
    try {
      AVL.v = await XB.c.get('aviso_lobby');
    } catch (e) {}
    AVL.t = Date.now();
  }
  const v = AVL.v;
  return v && typeof v === 'object' && v.txt && v.ate > Date.now() ? v : null;
}
// v213: chat silenciado pelo Criador (fica na lista "eventos" da conta: mudo:<até quando>)
const mudoAte = (r) =>
  arr(r && r.eventos).reduce((m, x) => {
    const k = /^mudo:(\d+)$/.exec(String(x));
    return k ? Math.max(m, +k[1]) : m;
  }, 0);
// v169: correio se limpa sozinho — presente/mensagem com mais de 20 dias some
const CORREIO_MS = 20 * 864e5;
const caixaValida = (cx) => arr(cx).filter((x) => x && (x.tipo === 'dm' || x.tipo === 'lenda' || !x.t || Date.now() - x.t < CORREIO_MS)); // v334: diamante não vence (v339: nem prêmio da Lenda)
// v168: EVENTOS DE RECARGA configuráveis pelo Painel do Criador (guardados em config 'recargas').
// Conta os diamantes comprados (pedidos pagos) dentro do período de cada evento e libera os prêmios.
// Itens entram em itens_pagos (nunca se perdem); moedas vão pro correio. Quem pegou fica marcado em
// "eventos" como 'rcp|<evento>|<prêmio>'.
const RC_RESGATE = 7 * 864e5; // dá para pegar o prêmio até 7 dias depois do fim
const RC_SAKURA = {
  id: 'rc_sakura',
  nome: 'Lua de Sakura',
  arte: 'bn_sakura',
  ini: Date.parse('2026-12-01T00:00:00-03:00'),
  fim: Date.parse('2027-01-10T23:59:59-03:00'),
  tiers: [
    { n: 100, k: 'a:av_samurai', nome: 'Avatar Samurai' },
    { n: 200, k: 'b:bn_sakura', nome: 'Banner Lua de Sakura' },
    { n: 500, k: 'b:bn_sombrio', nome: 'Banner Asas Sombrias' },
  ],
};
const RCG = { t: 0, list: null };
async function recargas(forca) {
  if (forca || !RCG.list || Date.now() - RCG.t > 20e3) {
    try {
      const v = await XB.c.get('recargas');
      RCG.list = Array.isArray(v) ? v : [RC_SAKURA]; // ainda não configurou: fica o da Lua de Sakura
    } catch (e) {
      if (!RCG.list) RCG.list = [RC_SAKURA];
    }
    RCG.t = Date.now();
  }
  return RCG.list;
}
// o evento que vale agora (ou o último que acabou há menos de 7 dias, pra pegar prêmio)
async function recargaAtual() {
  const now = Date.now(),
    L = await recargas();
  const at = L.filter((e) => e.ini <= now && now <= e.fim).sort((a, b) => a.fim - b.fim)[0];
  if (at) return { ev: at, ativo: true };
  const rec = L.filter((e) => e.fim < now && now <= e.fim + RC_RESGATE).sort((a, b) => b.fim - a.fim)[0];
  return rec ? { ev: rec, ativo: false } : null;
}
const rcPub = (e, ativo) => (e ? { id: e.id, nome: e.nome, arte: e.arte || 'bn_sakura', ini: e.ini, fim: e.fim, ativo: !!ativo, tiers: arr(e.tiers).map((x) => ({ n: x.n, k: x.k, nome: x.nome })) } : null);
const rcPego = (r, ev, k) => arr(r.eventos).includes('rcp|' + ev.id + '|' + k) || (!k.startsWith('m:') && ev.id === 'rc_sakura' && arr(r.itens_pagos).includes(k));
async function recargaTotal(uid, ev) {
  const L = await XB.p.lista(uid);
  return arr(L)
    .filter((q) => q && q.status === 'pago')
    .filter((q) => {
      const t = Date.parse(q.pago || q.criado);
      return t >= ev.ini && t <= ev.fim;
    })
    .reduce((a, q) => a + n0(q.diamantes), 0);
}
// confere o evento que o Criador mandou salvar
const RC_CATS = ['a', 'b', 'e', 'g', 'p', 'ch', 'm', 'w', 'r', 'l', 'i']; // w = skin da parede de gel (v203)
function rcValida(b) {
  const nome = limpaTxt(b.nome, 40),
    ini = Date.parse(String(b.ini || '')),
    fim = Date.parse(String(b.fim || ''));
  if (!nome) throw new Erro(400, 'Dê um nome pro evento.');
  if (!(ini > 0) || !(fim > ini)) throw new Erro(400, 'Datas inválidas (o fim tem que ser depois do começo).');
  if (fim - ini > 120 * 864e5) throw new Erro(400, 'O evento pode durar no máximo 120 dias.');
  const tiers = arr(b.tiers)
    .slice(0, 6)
    .map((x) => {
      const n = Math.floor(+x.n),
        k = String(x.k || ''),
        [cat, id] = k.split(':');
      if (!(n >= 1 && n <= 100000)) throw new Erro(400, 'Quantidade de diamantes inválida em um prêmio.');
      if (!RC_CATS.includes(cat) || !id || !/^[a-z0-9_]{1,40}$/.test(id)) throw new Erro(400, 'Prêmio inválido.');
      if (cat === 'm' && !(+id >= 1 && +id <= 1e6)) throw new Erro(400, 'Quantidade de moedas inválida.');
      return { n, k, nome: limpaTxt(x.nome, 40) || id };
    })
    .sort((a, b) => a.n - b.n);
  if (!tiers.length) throw new Erro(400, 'Coloque pelo menos 1 prêmio.');
  if (new Set(tiers.map((x) => x.k)).size !== tiers.length) throw new Erro(400, 'Tem prêmio repetido.');
  const arte = /^bn_[a-z0-9_]{1,30}$/.test(String(b.arte || '')) ? String(b.arte) : 'bn_sakura';
  return { id: /^rc_[a-z0-9]{3,20}$/.test(String(b.id || '')) ? String(b.id) : 'rc_' + Date.now().toString(36), nome, arte, ini, fim, tiers };
}
// uma mexida de diamantes por vez por conta (duas compras juntas não somem com nada)
const FILA_DM = new Map();
function filaDm(uid, fn) {
  const ant = FILA_DM.get(uid) || Promise.resolve();
  const p = ant.then(fn, fn);
  const fim = p.catch(() => {});
  FILA_DM.set(uid, fim);
  fim.then(() => FILA_DM.get(uid) === fim && FILA_DM.delete(uid));
  return p;
}
// v339: apara a lista de eventos sem perder a marca dos prêmios da Lenda
function evCorta(E, n) {
  if (E.length <= n) return E;
  const g = E.filter((x) => x === 'ld0' || String(x).startsWith('ld|'));
  return g.concat(E.filter((x) => !g.includes(x)).slice(-Math.max(20, n - g.length)));
}
// v156: explica o erro do pagamento (pro Criador e no /status)
let PAG_ERRO = null;
// ---------------------------------------------------------------- v290: loja de diamantes pelo Google Play
// GP_CONTA (só no Render, nunca no GitHub): o JSON da conta de serviço do Google Cloud com acesso ao Play Console.
// O app só abre o pagamento do Google; aqui a gente pergunta pro Google se a compra é real, entrega os diamantes e "consome" a compra.
const GP_PACOTE = process.env.GP_PACOTE || 'com.worldbullet.app';
let GP_SA = null,
  GP_ERRO = null;
try {
  const bruto = String(process.env.GP_CONTA || '').trim();
  if (bruto) {
    const j = JSON.parse(bruto.startsWith('{') ? bruto : Buffer.from(bruto, 'base64').toString('utf8'));
    if (j.client_email && j.private_key) GP_SA = { email: String(j.client_email), chave: String(j.private_key).replace(/\\n/g, '\n') };
    else console.warn('GP_CONTA sem client_email/private_key');
  }
} catch (e) {
  console.warn('GP_CONTA inválida (cole o JSON inteiro da chave)');
}
const GP_OK = !!GP_SA;
const GP_TK = { v: '', ate: 0 };
async function gpToken() {
  if (GP_TK.v && Date.now() < GP_TK.ate - 60e3) return GP_TK.v;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'),
    t = Math.floor(Date.now() / 1000),
    corpo = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: GP_SA.email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: t, exp: t + 3600 }),
    sig = crypto.createSign('RSA-SHA256').update(corpo).sign(GP_SA.chave).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + enc('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + enc(corpo + '.' + sig),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.access_token) {
    const e = new Error('google token ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
    e.status = r.status;
    throw e;
  }
  GP_TK.v = j.access_token;
  GP_TK.ate = Date.now() + (+j.expires_in || 3600) * 1000;
  return GP_TK.v;
}
async function gp(method, caminho) {
  const tk = await gpToken();
  const r = await fetch('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + enc(GP_PACOTE) + caminho, {
    method,
    headers: { Authorization: 'Bearer ' + tk, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: method === 'POST' ? '' : undefined,
  });
  const t = await r.text();
  let j = null;
  try {
    j = t ? JSON.parse(t) : null;
  } catch (e) {}
  if (!r.ok) {
    const e = new Error('google play ' + r.status + ' ' + t.slice(0, 300));
    e.status = r.status;
    throw e;
  }
  return j;
}
const gpConta = (uid) => crypto.createHash('sha256').update('wbgp:' + uid).digest('hex').slice(0, 40); // vai junto na compra (o Google devolve) — liga a compra à conta do jogo
const gpPedId = (tok) => 'g' + crypto.createHash('sha256').update(String(tok)).digest('hex').slice(0, 28);
function gpMotivo(e) {
  const s = e && e.status;
  if (s === 401 || s === 403) return 'O Google recusou o acesso: confira se a conta de serviço foi convidada no Play Console com "Ver dados financeiros" e "Gerenciar pedidos" (pode levar até 24h pra valer). ' + String(e.message).slice(0, 160);
  if (s === 400 && /token/i.test(e.message)) return 'A chave GP_CONTA não funcionou (JSON errado ou chave apagada). ' + String(e.message).slice(0, 160);
  return String((e && e.message) || e).slice(0, 220);
}
async function gpConsome(prod, tok) {
  try {
    await gp('POST', '/purchases/products/' + enc(prod) + '/tokens/' + enc(tok) + ':consume');
    return true;
  } catch (e) {
    console.warn('play consumir', e.message);
    return false;
  }
}
// ---------------------------------------------------------------- v291: ofertas e bônus da loja do app
// Oferta de R$ 0,99 (produto oferta099 na Play): aparece na 1ª vez que a pessoa abre a loja no app, dura 48 h,
// pode ser comprada 1 vez, e volta 30 dias depois de ter aparecido.
const OFERTA = { id: 'oferta099', d: 300, bonus: 0, preco: 0.99, dura: 48 * 3600e3, ciclo: 30 * 864e5 };
const OFS = { m: null, p: null, salvaT: 0, trava: new Set() };
async function ofMapa() {
  if (OFS.m) return OFS.m;
  if (!OFS.p)
    OFS.p = XB.c
      .get('ofertas')
      .catch(() => null)
      .then((x) => (OFS.m = OFS.m || new Map(Object.entries(x && typeof x === 'object' && !Array.isArray(x) ? x : {}))));
  return OFS.p;
}
function ofSalva() {
  clearTimeout(OFS.salvaT);
  OFS.salvaT = setTimeout(() => XB.c.set('ofertas', Object.fromEntries(OFS.m || [])).catch((e) => console.warn('ofertas: não salvou', e.message)), 1500);
}
async function ofEstado(uid, abrir) {
  if (!GP_OK || !uid) return null;
  const M = await ofMapa(),
    agora_ = Date.now();
  let e = M.get(uid);
  if ((!e || agora_ >= e.ini + OFERTA.ciclo) && abrir) {
    e = { ini: agora_, fim: agora_ + OFERTA.dura };
    M.set(uid, e);
    ofSalva();
  }
  if (!e || agora_ >= e.fim || (e.comprou && e.comprou >= e.ini)) return null;
  return { id: OFERTA.id, d: OFERTA.d, preco: OFERTA.preco, fim: e.fim };
}
async function dmBonusPct() {
  let p = 0;
  for (const e of await eventosAtivos()) if (e.tipo === 'dmbonus') p = Math.max(p, e.pct | 0);
  return Math.min(300, p);
}
async function creditaPlay(ped, ref) {
  if (!ped || ped.status === 'pago') return false;
  const marcou = await XB.p.marcaPago(ped.id, String(ref || 'play').slice(0, 80)); // só um "ganha" a corrida
  if (!marcou) return false;
  const ok = await filaDm(ped.uid, async () => {
    const r = await DB.get(ped.uid);
    if (!r) return false;
    await DB.update(ped.uid, { diamantes: n0(r.diamantes) + n0(ped.diamantes) });
    return true;
  });
  if (!ok) return false;
  avisa(ped.uid, { t: 'ct', dm: { n: n0(ped.diamantes) } });
  console.log('💎 venda Play', ped.id, ped.uid, ped.diamantes, ped.metodo, 'R$', ped.valor);
  mtr('venda', ped.uid, ped.valor); // v301
  return true;
}
// reembolsos/estornos feitos pelo Google: tira os diamantes de volta (o Google avisa pela lista de compras anuladas)
async function gpEstornos() {
  if (!GP_OK) return;
  try {
    const j = await gp('GET', '/purchases/voidedpurchases?maxResults=1000&startTime=' + (Date.now() - 29 * 864e5));
    for (const v of (j && j.voidedPurchases) || []) {
      if (!v || !v.purchaseToken) continue;
      const id = gpPedId(v.purchaseToken),
        ped = await XB.p.get(id);
      if (!ped || ped.status !== 'pago') continue;
      await XB.p.update(id, { status: 'estornado' });
      await filaDm(ped.uid, async () => {
        const r = await DB.get(ped.uid);
        if (r) await DB.update(ped.uid, { diamantes: Math.max(0, n0(r.diamantes) - n0(ped.diamantes)) });
        return true;
      });
      console.log('↩️ estorno Play', id, ped.uid, ped.diamantes);
    }
  } catch (e) {
    GP_ERRO = { quando: agora(), motivo: 'estornos: ' + gpMotivo(e) };
    console.warn('play estornos', e.message);
  }
}
if (GP_OK) {
  setTimeout(gpEstornos, 3 * 60e3);
  const ti = setInterval(gpEstornos, 6 * 3600e3);
  if (ti.unref) ti.unref();
}
function mpMotivo(e) {
  const t = String((e && e.message) || '').toLowerCase(),
    st = e && e.status;
  if (st === 401 || /invalid access token|invalid_token|unauthorized/.test(t)) return 'A chave MP_TOKEN no Render está errada ou foi renovada. Copie o Access Token de produção de novo e cole no Render.';
  if (/key enabled|without key|chave pix|pix key|qr render/.test(t)) return 'A conta de recebimento ainda não tem chave Pix. No app: Pix → Minhas chaves → cadastrar (pode ser a aleatória).';
  if (/unauthorized use of live credentials|live credentials/.test(t)) return 'As credenciais de produção ainda não foram ativadas no painel de desenvolvedor.';
  if (/users involved|payer/.test(t)) return 'O pagamento recusou o e-mail do comprador (teste com outra conta, não a mesma conta que recebe).';
  if (/date_of_expiration|expiration/.test(t)) return 'Data de validade do Pix recusada.';
  if (/fetch failed|enotfound|econnreset|etimedout|timeout/.test(t)) return 'O servidor de pagamento não respondeu (internet). Tente de novo.';
  return 'Erro do pagamento: ' + String((e && e.message) || '').replace(/^mercadopago\s*/i, '').slice(0, 160);
}
async function mp(method, caminho, body, idem) {
  const h = { Authorization: 'Bearer ' + MP_TOKEN, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (idem) h['X-Idempotency-Key'] = idem;
  const r = await fetch(MP_API + caminho, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j = null;
  try {
    j = t ? JSON.parse(t) : null;
  } catch (e) {}
  if (!r.ok) {
    const e = new Error('mercadopago ' + r.status + ' ' + t.slice(0, 300));
    e.status = r.status;
    throw e;
  }
  return j;
}
async function emailSair(req, res) {
  const q = new URLSearchParams((req.url || '').split('?')[1] || ''),
    uid = String(q.get('u') || ''),
    ok = okUid(uid) && q.get('s') === tokNoMail(uid);
  let txt = 'Link inválido.';
  if (ok) {
    try {
      const r = await DB.get(uid);
      if (r && !semEmailJogo(r)) await DB.update(uid, { eventos: arr(r.eventos).concat('nomail') });
      txt = 'Pronto! Você não vai mais receber e-mails do Criador do WorldBullet. (O código de trocar a senha continua chegando se você pedir.)';
    } catch (e) {
      txt = 'Não deu agora. Tente de novo mais tarde.';
    }
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WorldBullet</title><body style="background:#14112a;color:#eee;font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:90vh;text-align:center;padding:20px"><div><h2 style="color:#ffc928">WorldBullet</h2><p>' + txt + '</p></div></body>');
}
function siteBase(req) {
  if (SITE_URL) return SITE_URL;
  const host = String((req && (req.headers['x-forwarded-host'] || req.headers.host)) || '').split(',')[0].trim();
  const proto = String((req && req.headers['x-forwarded-proto']) || 'https').split(',')[0].trim();
  return host ? proto + '://' + host : '';
}
// pagamento aprovado: entrega os diamantes (uma vez só por pedido)
async function creditaPedido(ped, pg) {
  if (!ped || ped.status === 'pago') return false;
  if (!pg || pg.status !== 'approved') return false;
  if (String(pg.external_reference) !== String(ped.id)) return false;
  if (Math.abs(+pg.transaction_amount - +ped.valor) > 0.01) {
    console.warn('pagamento com valor diferente', ped.id, pg.transaction_amount, ped.valor);
    return false;
  }
  const marcou = await XB.p.marcaPago(ped.id, String(pg.id)); // só um "ganha" a corrida
  if (!marcou) return false;
  const ok = await filaDm(ped.uid, async () => {
    const r = await DB.get(ped.uid);
    if (!r) return false;
    await DB.update(ped.uid, { diamantes: n0(r.diamantes) + n0(ped.diamantes) });
    return true;
  });
  if (!ok) return false;
  avisa(ped.uid, { t: 'ct', dm: { n: n0(ped.diamantes) } });
  console.log('💎 venda', ped.id, ped.uid, ped.diamantes, 'R$', ped.valor);
  mtr('venda', ped.uid, ped.valor); // v301
  return true;
}
async function confereNoMP(ped) {
  if (!ped || ped.status === 'pago' || !MP_OK) return ped;
  try {
    const j = await mp('GET', '/v1/payments/search?external_reference=' + enc(ped.id) + '&sort=date_created&criteria=desc');
    for (const pg of (j && j.results) || []) if (await creditaPedido(ped, pg)) return Object.assign({}, ped, { status: 'pago' });
  } catch (e) {
    console.warn('mercadopago busca', e.message);
  }
  return ped;
}
// aviso do Mercado Pago (webhook): sempre confere o pagamento direto na API (ninguém consegue fingir)
async function mpWebhook(req, res, url) {
  let body = '';
  req.on('data', (d) => {
    if (body.length < 20000) body += d;
  });
  req.on('end', async () => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    try {
      const q = new URL(url, 'http://x').searchParams;
      let id = q.get('data.id') || q.get('id'),
        tipo = q.get('type') || q.get('topic');
      try {
        const j = JSON.parse(body || '{}');
        if (j && j.data && j.data.id) id = j.data.id;
        if (j && j.type) tipo = j.type;
      } catch (e) {}
      if (!id || (tipo && tipo !== 'payment')) return;
      if (!/^\d{1,20}$/.test(String(id))) return;
      const pg = await mp('GET', '/v1/payments/' + id);
      const ped = pg && pg.external_reference ? await XB.p.get(String(pg.external_reference)) : null;
      if (ped) await creditaPedido(ped, pg);
    } catch (e) {
      console.warn('webhook mercadopago', e.message);
    }
  });
}

const RANK = { t: 0, br: null, cs: null, p: null }; // ranking guardado por 45 s (não pesa no banco)
// =====================================================================
//  v113: DENÚNCIAS, RECUPERAR SENHA POR E-MAIL, EVENTOS E GUILDAS
// =====================================================================
// ---- ranking carregado (também serve para os pontos das guildas) ----
async function carregaRank() {
  if (Date.now() - RANK.t < 45e3 && RANK.br) return;
  if (!RANK.p)
    RANK.p = DB.ranking()
      .then((rows) => {
        const L = (rows || [])
          .filter((r) => r && !r.banido && +r.tmp === tmpAtual()) // v202: só quem jogou nesta temporada (14 dias)
          .map((r) => ({ uid: r.uid, nome: r.nome, vf: r.vf | 0, g: r.guilda || null, rp: Math.max(0, +r.rp || 0), st4: Math.max(0, +r.st4 || 0), wins: +r.wins || 0, kills: +r.kills || 0, tt: pfCampo(r, 'tt'), av: pfCampo(r, 'av'), bn: pfCampo(r, 'bn'), ch: pfCampo(r, 'ch') }));
        RANK.br = L.filter((r) => r.rp > 0).sort((a, b) => b.rp - a.rp || b.wins - a.wins);
        RANK.cs = L.filter((r) => r.st4 > 0).sort((a, b) => b.st4 - a.st4 || b.wins - a.wins);
        RANK.pts = {};
        for (const r of L) RANK.pts[r.uid] = r.rp + r.st4 * 40;
        RANK.t = Date.now();
      })
      .finally(() => (RANK.p = null));
  await RANK.p;
}
// ---- guildas em cache (tags no ranking e na busca) ----
const GC = { t: 0, list: [], by: {} };
async function guildasCache(forca) {
  if (!forca && Date.now() - GC.t < 30e3) return GC;
  try {
    GC.list = (await XB.g.list()) || [];
  } catch (e) {
    GC.list = GC.list || [];
  }
  GC.by = {};
  for (const g of GC.list) GC.by[g.id] = g;
  GC.t = Date.now();
  return GC;
}
const gTag = (id) => (id && GC.by[id] ? GC.by[id].tag : null);

// ---------------- DENÚNCIAS ----------------
const MOTIVOS = { trapaca: 'Trapaça / hack', nome: 'Nome ofensivo', ofensa: 'Ofensa / preconceito', antijogo: 'Atrapalhando o time', outro: 'Outro' };
// ---------------- E-MAIL (Brevo) ----------------
// v249: aceita o nome da variável escrito de outros jeitos (maiúscula/minúscula, espaço, BREVO_API_KEY, EMAIL_FROM...)
function envAlgum(nomes) {
  for (const n of nomes) if (envLimpo(n)) return envLimpo(n);
  const norm = (k) => String(k).toUpperCase().replace(/[^A-Z0-9]/g, ''),
    alvos = nomes.map(norm);
  for (const k of Object.keys(process.env)) if (alvos.includes(norm(k)) && envLimpo(k)) return envLimpo(k);
  return '';
}
const BREVO_KEY = envAlgum(['BREVO_KEY', 'BREVO_API_KEY', 'BREVO_APIKEY', 'BREVO', 'SENDINBLUE_KEY', 'SENDINBLUE_API_KEY']),
  EMAIL_DE = (/[^\s<>"']+@[^\s<>"']+\.[a-z]{2,}/i.exec(envAlgum(['EMAIL_DE', 'EMAIL_FROM', 'EMAIL_REMETENTE', 'REMETENTE', 'BREVO_EMAIL', 'BREVO_SENDER', 'SENDER_EMAIL'])) || [''])[0].toLowerCase(),
  BREVO_URL = envLimpo('BREVO_URL') || 'https://api.brevo.com/v3/smtp/email',
  MAIL_OK = !!(BREVO_KEY && EMAIL_DE);
const okEmail = (e) => typeof e === 'string' && e.length <= 80 && /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i.test(e);
const mascara = (e) => (e ? String(e).replace(/^(.)(.*)(@.*)$/, (m, a, b, c) => a + '*'.repeat(Math.min(6, b.length || 1)) + c) : null);
async function mandaEmail(para, assunto, html) {
  const r = await fetch(BREVO_URL, {
    method: 'POST',
    headers: { 'api-key': BREVO_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: 'WorldBullet', email: EMAIL_DE }, to: [{ email: para }], subject: assunto, htmlContent: html }),
  });
  if (!r.ok) throw new Error('email ' + r.status + ' ' + (await r.text()).slice(0, 200));
}
// v248: e-mail do Criador pros jogadores (um jogador ou todos), com link pra parar de receber
const tokNoMail = (uid) => crypto.createHmac('sha256', SEGREDO).update('nomail|' + uid).digest('hex').slice(0, 24);
const semEmailJogo = (r) => arr(r.eventos).includes('nomail');
const escHtml = (t) => String(t || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function emailCriadorHtml(nome, titulo, msg, base, uid) {
  const sair = base ? base + '/email/sair?u=' + encodeURIComponent(uid) + '&s=' + tokNoMail(uid) : '';
  return (
    '<div style="background:#14112a;padding:24px 12px;font-family:Arial,sans-serif"><div style="max-width:520px;margin:0 auto;background:#1f1a3d;border-radius:14px;overflow:hidden;border:2px solid #ffc928">' +
    '<div style="background:linear-gradient(90deg,#ffc928,#f0a800);padding:14px 18px;font-size:22px;font-weight:900;font-style:italic;color:#221500">WORLD<span style="color:#fff">BULLET</span></div>' +
    '<div style="padding:20px 18px;color:#eee;font-size:16px;line-height:1.5"><p style="margin:0 0 10px">Olá, <b>' + escHtml(nome) + '</b>!</p>' +
    (titulo ? '<h2 style="color:#ffc928;margin:0 0 10px;font-size:20px">' + escHtml(titulo) + '</h2>' : '') +
    '<p style="margin:0 0 18px">' + escHtml(msg).replace(/\n/g, '<br>') + '</p>' +
    (base ? '<a href="' + base + '" style="display:inline-block;background:#ffc928;color:#221500;font-weight:900;text-decoration:none;padding:12px 22px;border-radius:10px">🎮 JOGAR AGORA</a>' : '') +
    '<p style="margin:20px 0 0;color:#aaa;font-size:13px">— Criador do WorldBullet</p></div>' +
    (sair ? '<div style="padding:10px 18px;background:#17132e;color:#888;font-size:11px">Você recebeu porque tem e-mail na sua conta do WorldBullet. <a href="' + sair + '" style="color:#aaa">Não quero mais receber esses e-mails</a> (o código de trocar a senha continua chegando).</div>' : '') +
    '</div></div>'
  );
}
const EMAIL_ENVIO = { on: false, ok: 0, erro: 0, total: 0, t: 0 };
// ======================= v254: NOTIFICAÇÕES NO CELULAR (Web Push) =======================
// Sem pacote do npm: a chave (VAPID) sai do SEGREDO (sempre a mesma) e a mensagem é
// criptografada do jeito que o padrão pede (RFC 8291 / 8292), só com o crypto do Node.
const b64u = (b) => Buffer.from(b).toString('base64url');
const VAPID = (() => {
  try {
    const d = crypto.createHmac('sha256', SEGREDO).update('vapid|v1').digest();
    const ec = crypto.createECDH('prime256v1');
    ec.setPrivateKey(d);
    const pub = ec.getPublicKey();
    const key = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
    return { pub: b64u(pub), key };
  } catch (e) {
    console.warn('push sem chave:', e.message);
    return null;
  }
})();
const hk = (salt, ikm, info, n) => {
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  return crypto.createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, n);
};
function pushCifra(sub, texto) {
  const ua = Buffer.from(sub.keys.p256dh, 'base64url'),
    auth = Buffer.from(sub.keys.auth, 'base64url');
  const eu = crypto.createECDH('prime256v1');
  eu.generateKeys();
  const asPub = eu.getPublicKey(),
    seg = eu.computeSecret(ua);
  const ikm = hk(auth, seg, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32);
  const salt = crypto.randomBytes(16);
  const cek = hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
    nonce = hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const corpo = Buffer.concat([c.update(Buffer.concat([Buffer.from(texto), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, corpo]);
}
function pushJwt(endpoint) {
  const aud = new URL(endpoint).origin;
  const h = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' })),
    p = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:' + (EMAIL_DE || 'contato@worldbullet.app') }));
  const sig = crypto.sign('sha256', Buffer.from(h + '.' + p), { key: VAPID.key, dsaEncoding: 'ieee-p1363' });
  return h + '.' + p + '.' + b64u(sig);
}
// manda 1 notificação; devolve 'ok', 'some' (a inscrição morreu: apaga) ou 'erro'
async function pushManda(sub, msg) {
  if (!VAPID || !sub || !sub.endpoint || !sub.keys) return 'erro';
  try {
    const r = await fetch(sub.endpoint, {
      method: 'POST',
      headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal', Authorization: 'vapid t=' + pushJwt(sub.endpoint) + ', k=' + VAPID.pub },
      body: pushCifra(sub, JSON.stringify(msg)),
    });
    if (r.status === 404 || r.status === 410) return 'some';
    return r.ok ? 'ok' : 'erro';
  } catch (e) {
    return 'erro';
  }
}
const PUSH_ENVIO = { on: false, total: 0, ok: 0, erro: 0, some: 0, t: 0 };
async function pushTodos(msg, filtro) {
  if (PUSH_ENVIO.on) throw new Erro(429, 'Já tem um envio acontecendo. Espere terminar.');
  const L = (await DB.comPush()).filter((x) => x.push && x.push.endpoint && !x.banido && (!filtro || filtro(x)));
  Object.assign(PUSH_ENVIO, { on: true, total: L.length, ok: 0, erro: 0, some: 0, t: Date.now() });
  (async () => {
    for (let i = 0; i < L.length; i += 20) {
      await Promise.all(
        L.slice(i, i + 20).map(async (x) => {
          const st = await pushManda(x.push, msg);
          PUSH_ENVIO[st]++;
          if (st === 'some') await DB.update(x.uid, { push: null }).catch(() => {});
        }),
      );
    }
    PUSH_ENVIO.on = false;
    console.log('🔔 notificações:', PUSH_ENVIO.ok, 'de', PUSH_ENVIO.total);
  })().catch(() => (PUSH_ENVIO.on = false));
  return L.length;
}
// aviso automático todo dia às 18h (Brasília) pra quem ainda não jogou hoje.
// No plano grátis do Render o servidor dorme sem ninguém online: aí o aviso sai quando ele acordar (até 22h).
let PUSH_DIA = '';
setInterval(async () => {
  try {
    const br = new Date(Date.now() - 3 * 3600e3),
      dia = br.toISOString().slice(0, 10),
      hora = br.getUTCHours();
    if (hora < 18 || hora >= 22 || PUSH_DIA === dia || PUSH_ENVIO.on) return;
    PUSH_DIA = dia;
    const ini = Date.parse(dia + 'T03:00:00Z'); // meia-noite em Brasília
    const frases = [
      ['🎁 Seu baú do dia está esperando!', 'Entre no WorldBullet e pegue as moedas de hoje.'],
      ['🎯 Missões novas chegaram', 'Tem 3 missões do dia te esperando. Bora pra ilha?'],
      ['🪂 A ilha está chamando', 'Seus amigos já estão pulando. Pegue o baú do dia e jogue!'],
    ];
    const f = frases[Math.floor(Math.random() * frases.length)];
    await pushTodos({ t: f[0], b: f[1], tag: 'diario', u: '/?app=1' }, (x) => !(Date.parse(x.visto) >= ini));
  } catch (e) {}
}, 10 * 60e3);
const hashCodigo = (uid, cod) => crypto.createHmac('sha256', SEGREDO).update('reset|' + uid + '|' + cod).digest('hex');
// ---------------- EVENTOS ----------------
const EV = { t: 0, list: [] };
async function eventosAtivos(forca) {
  if (forca || Date.now() - EV.t > 20e3) {
    try {
      EV.list = arr(await XB.c.get('eventos'));
    } catch (e) {}
    EV.t = Date.now();
  }
  const now = Date.now();
  return EV.list.filter((e) => e && e.fim > now && e.ini <= now);
}
// ---------------- CORREIO PARA TODOS (v132) ----------------
// O Criador manda uma vez; cada jogador recebe no correio quando entra no jogo (até a data de fim).
// Quem já recebeu fica marcado em "eventos" com 'cg:' na frente (não precisa mudar o banco).
const CG = { t: 0, list: [] };
async function correioGlobal(forca) {
  if (forca || Date.now() - CG.t > 20e3) {
    try {
      CG.list = arr(await XB.c.get('correio'));
    } catch (e) {}
    CG.t = Date.now();
  }
  const now = Date.now();
  return CG.list.filter((x) => x && x.fim > now && x.ini <= now);
}
async function entregaGlobais(r) {
  if (!r || r.banido) return r;
  let L;
  try {
    L = await correioGlobal();
  } catch (e) {
    return r;
  }
  if ((r.vf | 0) > 0) L = L.concat(VF_KIT); // v163: kit dos verificados (uma vez)
  if (!L.length || !L.some((x) => !arr(r.eventos).includes('cg:' + x.id))) return r;
  try {
    return await filaDm(r.uid, async () => {
      const a = await DB.get(r.uid); // lê de novo dentro da fila (não entrega duas vezes)
      if (!a) return r;
      const ja = arr(a.eventos),
        nv = L.filter((x) => !ja.includes('cg:' + x.id));
      if (!nv.length) return a;
      const caixa = arr(a.caixa)
        .concat(nv.map((x) => Object.assign({ id: novoId(), de: x.de || 'WorldBullet', t: Date.now() }, x.item)))
        .filter(cxCabe);
      const a2 = await DB.update(a.uid, { caixa, eventos: evCorta(ja.concat(nv.map((x) => 'cg:' + x.id)), 200) });
      return a2 || Object.assign(a, { caixa });
    });
  } catch (e) {
    console.warn('entregaGlobais', e.message);
    return r;
  }
}
const cgPub = (x) => ({ id: x.id, ini: x.ini, fim: x.fim, de: x.de, tipo: x.item.tipo, msg: x.item.msg || '', premio: x.item.tipo === 'moedas' ? (x.item.n | 0) + ' moedas' : x.item.tipo === 'item' ? x.item.nome || x.item.item : 'Mensagem' });
const fatorMoedas = () => (EV.list.some((e) => e && e.tipo === 'moedas2x' && e.fim > Date.now() && e.ini <= Date.now()) ? 2 : 1);
const evPub = (e) => ({ id: e.id, tipo: e.tipo, nome: e.nome, ini: e.ini, fim: e.fim, pct: e.tipo === 'dmbonus' ? e.pct | 0 : undefined, premio: e.tipo === 'presente' ? (e.item ? e.item.nome : (e.n | 0) + ' moedas') : null });
// ---------------- GUILDAS ----------------
const EMBLEMAS = ['🛡️', '⚔️', '🔥', '🐊', '🦅', '💀', '👑', '⚡', '🌊', '🌴', '🐆', '🎯', '🐍', '🦈', '🌙', '⭐'];
const GMAX = 30;
const chaveG = (n) =>
  String(n)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const cargoDe = (g, uid) => (arr(g.membros).find((m) => m.u === uid) || {}).c || null;
const gPontos = (g) => arr(g.membros).reduce((t, m) => t + ((RANK.pts || {})[m.u] || 0), 0);
async function gAvisa(g, msg, so) {
  for (const m of arr(g.membros)) if (!so || so.includes(m.c)) avisa(m.u, msg);
}
async function gDetalhe(g, eu) {
  await carregaRank();
  const ids = arr(g.membros).map((m) => m.u),
    P = await DB.many(ids),
    by = {};
  for (const p of P) by[p.uid] = p;
  const ordem = { lider: 0, vice: 1, membro: 2 };
  const membros = arr(g.membros)
    .filter((m) => by[m.u])
    .map((m) => ({ uid: m.u, nome: by[m.u].nome, vf: by[m.u].vf | 0, c: m.c, on: !!onlineDe(m.u), pts: (RANK.pts || {})[m.u] || 0 }))
    .sort((a, b) => ordem[a.c] - ordem[b.c] || b.pts - a.pts);
  const o = { id: g.id, nome: g.nome, tag: g.tag, emblema: g.emblema, descr: g.descr || '', aberta: !!g.aberta, n: membros.length, max: GMAX, pontos: gPontos(g), membros };
  const c = eu ? cargoDe(g, eu) : null;
  if (c) {
    o.eu = c;
    o.chat = arr(g.chat).slice(-40);
    if (c === 'lider' || c === 'vice') o.pedidos = (await DB.many(arr(g.pedidos))).map(publico);
  }
  return o;
}
// tira alguém da guilda (sair, expulso ou conta excluída)
async function gTira(g, uid, motivo) {
  const resto = arr(g.membros).filter((m) => m.u !== uid);
  await DB.update(uid, { guilda: null }).catch(() => {});
  if (!resto.length) {
    await XB.g.remove(g.id);
    GC.t = 0;
    return null;
  }
  if (cargoDe(g, uid) === 'lider') {
    const nv = resto.find((m) => m.c === 'vice') || resto[0];
    nv.c = 'lider';
  }
  const chat = arr(g.chat)
    .concat({ s: 1, m: motivo, t: Date.now() })
    .slice(-40);
  const ng = await XB.g.update(g.id, { membros: resto, chat });
  GC.t = 0;
  gAvisa(ng || g, { t: 'gch' });
  return ng;
}

const API = {
  async registrar(b, ip) {
    if (estourou('reg:' + ip, 6, 3600e3)) throw new Erro(429, 'Muitas contas criadas daqui. Tente mais tarde.');
    const usuario = String(b.usuario || '').toLowerCase().trim(),
      senha = String(b.senha || '');
    if (!okUser(usuario)) throw new Erro(400, 'Usuário: 3 a 16 letras minúsculas, números, _ ou .');
    if (senha.length < 6 || senha.length > 64) throw new Erro(400, 'A senha precisa ter de 6 a 64 caracteres.');
    const perfil = objOk(b.perfil, 65536) ? b.perfil : {},
      stats = confereNovo(objOk(b.stats, 65536) ? b.stats : {});
    if (await DB.byUser(usuario)) throw new Erro(409, 'Esse nome de usuário já existe.');
    let nome0 = limpaNome(b.nome || perfil.name);
    if (!(await nomeLivre(nome0, null))) nome0 = (await nomeLivre(usuario.slice(0, 14), null)) ? usuario.slice(0, 14) : usuario.slice(0, 10) + Math.floor(1000 + Math.random() * 9000);
    perfil.name = nome0;
    const h = await hashSenha(senha),
      adm = !!ADMIN && usuario === ADMIN;
    let uid = null;
    for (let i = 0; i < 12; i++) {
      if (!uid) uid = await proxId(); // próximo ID da fila
      perfil.uid = uid;
      const row = contaNova({ uid, usuario, nome: nome0, senha: h, perfil, stats, vf: adm ? 2 : 0, admin: adm });
      const r = await DB.insert(row);
      if (r) {
        mtr('novo', uid); // v301
        return { token: fazToken(uid, await sessNova(uid)), conta: await minha(r, true) };
      }
      if (await DB.byUser(usuario)) throw new Erro(409, 'Esse nome de usuário já existe.');
      uid = null;
    }
    throw new Erro(500, 'Não deu para criar a conta agora. Tente de novo.');
  },
  async entrar(b, ip) {
    if (estourou('ent:' + ip, 30, 600e3)) throw new Erro(429, 'Muitas tentativas. Espere uns minutos.');
    const usuario = String(b.usuario || '').toLowerCase().trim(),
      senha = String(b.senha || '').slice(0, 64);
    if (RL.has('falha:' + usuario) && RL.get('falha:' + usuario)[1] >= 8 && Date.now() - RL.get('falha:' + usuario)[0] < 900e3)
      throw new Erro(429, 'Muitas senhas erradas nessa conta. Espere 15 minutos.');
    let r = okUser(usuario) ? await DB.byUser(usuario) : null;
    const ok = await confereSenha(senha, r ? r.senha : SENHA_FALSA);
    if (!r || !ok) {
      estourou('falha:' + usuario, 1e9, 900e3);
      throw new Erro(401, 'Usuário ou senha errados.');
    }
    RL.delete('falha:' + usuario);
    r = await banChk(r); // v139: suspensa? mostra o tempo e o motivo
    const patch = { visto: agora() };
    if (ADMIN && usuario === ADMIN && !r.admin) Object.assign(patch, { admin: true, vf: 2 });
    r = (await DB.update(r.uid, patch)) || r;
    return { token: fazToken(r.uid, await sessNova(r.uid)), conta: await minha(r, true) };
  },
  // v134: qual é a versão do jogo agora (o jogo aberto confere e mostra "atualização disponível")
  async versao() {
    return { v: GAME_VER, rein: REIN.ate > Date.now() ? REIN.ate : 0 };
  },
  async eu(b) {
    const r = await quem(b),
      o = { conta: await minha(r, !!b.full) };
    if (leToken(b.token) !== r.uid) o.token = fazToken(r.uid, (await sessMapa()).get(r.uid)); // ID mudou: crachá novo
    if (!arr(r.eventos).includes('ld0')) ldDa(r).catch(() => {}); // v339: quem já foi Lenda recebe ao entrar
    return o;
  },
  async salvar(b) {
    const r = await quem(b);
    if (estourou('sv:' + r.uid, 30, 60e3)) throw new Erro(429, 'Calma: salvando rápido demais.');
    if (!objOk(b.perfil, 65536) || !objOk(b.stats, 65536)) throw new Erro(400, 'Progresso grande demais.');
    b.perfil.uid = r.uid;
    b.perfil.name = r.nome; // v151: o nick só muda pela troca oficial
    let voltou = false;
    {
      const gp = GASTO_PRES.get(r.uid); // v268: logo depois de presentear, as moedas não sobem
      if (gp && Date.now() < gp && b.stats && n0(b.stats.coins) > n0(obj(r.stats).coins)) {
        b.stats.coins = n0(obj(r.stats).coins);
        voltou = true;
      }
    }
    const seg = (Date.now() - (Date.parse(r.visto) || 0)) / 1000,
      cortou = r.admin ? [] : confereStats(r.stats, b.stats, seg, r.uid); // v233: o Criador ajusta o próprio progresso no painel
    // v263: itens exclusivos só ficam com quem tem direito (o servidor confere)
    const tira = r.admin ? [] : exclusivosTira(r, b.perfil);
    if (!r.admin) {
      await skinsCfg().catch(() => {});
      await royales().catch(() => {}); // v340
      tira.push(...skinsTira(r, b.perfil, b.stats)); // v327
      tira.push(...roupaDmTira(r, b.perfil)); // v339
      const tl = lojaConfere(r, b.perfil, b.stats); // v266: loja segura
      if (tl.length) {
        tira.push(...tl);
        console.warn('anti-trapaça (loja)', r.uid, r.nome, tl.join(', '));
      }
    }
    try {
      await torneioSoma(r, obj(r.stats), b.stats); // v266: torneio semanal
    } catch (e) {}
    try {
      await zbrSoma(r, obj(r.stats), b.stats); // v283: ranking zumbi
    } catch (e) {}
    const patchSv = { perfil: b.perfil, stats: Object.assign({}, b.stats, { likes: n0((r.stats || {}).likes) }), visto: agora() };
    let volta = 0;
    if (tira.includes('bandeirao_wb') && arr(obj(r.perfil).owned).includes('bandeirao_wb') && !arr(r.eventos).includes('bdw_volta')) {
      patchSv.eventos = arr(r.eventos).concat('bdw_volta'); // comprou antes de virar exclusivo: as moedas voltam
      volta = 4500;
    }
    const rSv = (await DB.update(r.uid, patchSv)) || r;
    {
      const dm = n0(b.stats && b.stats.matches) - n0(obj(r.stats).matches); // v301
      if (dm > 0 && dm < 50) mtr('partidas', r.uid, dm);
      convPagaSeDer(rSv, b.stats && b.stats.matches);
    }
    if (volta)
      await daPresente(rSv, { tipo: 'moedas', n: volta, msg: '🏴 O Bandeirão WB virou prêmio exclusivo de quem testa o app da Play Store. Aqui estão de volta as suas 4500 moedas!' }, 'WorldBullet').catch(() => {});
    if (cortou.length) console.warn('anti-trapaça (salvar)', r.uid, r.nome, cortou.join(', '));
    ldDa(r, b.stats).catch((e) => console.warn('lenda', e.message)); // v339
    return { ok: true, ajuste: cortou.length || voltou ? { rp: b.stats.rp, st4: b.stats.st4, coins: b.stats.coins, matches: b.stats.matches, kills: b.stats.kills, wins: b.stats.wins } : null, tira: tira.length ? tira : undefined };
  },
  // v268: mandar moedas pra um amigo (até 3 por dia, o servidor desconta na hora)
  async presentear(b) {
    const r = await quem(b);
    if (estourou('pres:' + r.uid, 10, 600e3)) throw new Erro(429, 'Calma.');
    const uid = String(b.uid || ''),
      n = Math.floor(+b.n);
    if (![100, 300, 500, 1000].includes(n)) throw new Erro(400, 'Valor inválido.');
    if (!uid || uid === r.uid) throw new Erro(400, 'Amigo inválido.');
    if (!arr(r.amigos).map(String).includes(uid)) throw new Erro(400, 'Só dá pra presentear quem é seu amigo.');
    const hoje = diaBR(),
      feitos = arr(r.eventos).filter((x) => String(x).startsWith('pres|' + hoje)).length;
    if (feitos >= 3) throw new Erro(400, 'Hoje você já mandou 3 presentes. Amanhã tem mais!');
    const st = obj(r.stats);
    if (n0(st.coins) < n) throw new Erro(400, 'Você não tem moedas suficientes.');
    const a = await DB.get(uid);
    if (!a) throw new Erro(404, 'Amigo não encontrado.');
    const novo = Object.assign({}, st, { coins: n0(st.coins) - n });
    await DB.update(r.uid, { stats: novo, eventos: evCorta(arr(r.eventos).concat('pres|' + hoje + '|' + uid), 200) });
    GASTO_PRES.set(r.uid, Date.now() + 90e3);
    await daPresente(a, { tipo: 'moedas', n, msg: '🎁 ' + r.nome + ' te mandou ' + n + ' moedas!' }, r.nome);
    return { ok: true, coins: novo.coins, hoje: feitos + 1 };
  },
  // v283: ranking semanal do Modo Zumbi
  async zumbi(b) {
    await zbrVira();
    const uid = leToken(b.token),
      L = Object.entries(ZBR.pts)
        .map(([u, v]) => ({ u, n: v[0], o: n0(v[1]), a: n0(v[2]) }))
        .filter((x) => x.o > 0)
        .sort((a, c) => c.o - a.o || c.a - a.a);
    const pos = uid ? L.findIndex((x) => x.u === uid) + 1 : 0;
    return { sem: ZBR.sem, fim: torneioFim(), premios: ZB_PREMIO, top: L.slice(0, 30).map((x) => ({ n: x.n, o: x.o, a: x.a, eu: x.u === uid })), eu: uid ? { pos, o: pos ? L[pos - 1].o : 0 } : null, total: L.length, ult: ZBR.ult };
  },
  // v266: torneio semanal (ranking da semana)
  async torneio(b) {
    await torneioVira();
    const uid = leToken(b.token),
      L = Object.entries(TOR.pts)
        .map(([u, v]) => ({ u, n: v[0], p: v[1] }))
        .filter((x) => x.p > 0)
        .sort((a, c) => c.p - a.p);
    const pos = uid ? L.findIndex((x) => x.u === uid) + 1 : 0;
    return {
      sem: TOR.sem,
      fim: torneioFim(),
      premios: TORNEIO_PREMIO,
      top: L.slice(0, 30).map((x) => ({ n: x.n, p: x.p, eu: x.u === uid })),
      eu: uid ? { pos, p: pos ? L[pos - 1].p : 0 } : null,
      total: L.length,
      ult: TOR.ult,
      guildas: Object.entries(TOR.gp)
        .map(([id, v]) => ({ n: v[0], tag: v[1], p: v[2], id }))
        .filter((x) => x.p > 0)
        .sort((a, c) => c.p - a.p)
        .slice(0, 20),
      gpremios: GUERRA_PREMIO,
      gult: TOR.gult,
    };
  },
  // v263: a partida começou (ficha da prova de partida)
  async partida(b) {
    const r = await quem(b);
    if (estourou('pt:' + r.uid, 12, 600e3)) throw new Erro(429, 'Calma.');
    return { ok: ptFicha(r.uid) };
  },
  // v286: o jogo pergunta se o login com Google está ligado (e se esta conta já tem Google)
  async googleCfg(b) {
    const out = { id: GOOGLE_IDS[0] || '' };
    const uid = leToken(b.token);
    if (uid && out.id) {
      const M = await ggMapa();
      for (const [, v] of M)
        if (v.u === uid) {
          out.ligado = true;
          out.email = ggMascara(v.e);
          break;
        }
    }
    return out;
  },
  // v286: entrar com Google (cria a conta na primeira vez) ou ligar o Google na conta que já existe
  async google(b, ip) {
    if (estourou('gg:' + ip, 20, 600e3)) throw new Erro(429, 'Muitas tentativas. Espere um pouco.');
    const G = await ggConfere(b.cred),
      M = await ggMapa();
    if (b.modo === 'ligar') {
      const r = await quem(b);
      await ggPoe(G, M, r.uid);
      return { ok: true, email: ggMascara(G.email) };
    }
    // v310: "Já tenho conta": confere usuário e senha e já liga o Google nela
    if (b.modo === 'entrarLigar') {
      const usuario = String(b.usuario || '').toLowerCase().trim(),
        senha = String(b.senha || '').slice(0, 64);
      if (RL.has('falha:' + usuario) && RL.get('falha:' + usuario)[1] >= 8 && Date.now() - RL.get('falha:' + usuario)[0] < 900e3)
        throw new Erro(429, 'Muitas senhas erradas nessa conta. Espere 15 minutos.');
      let r = okUser(usuario) ? await DB.byUser(usuario) : null;
      const ok = await confereSenha(senha, r ? r.senha : SENHA_FALSA);
      if (!r || !ok) {
        estourou('falha:' + usuario, 1e9, 900e3);
        throw new Erro(401, 'Usuário ou senha errados.');
      }
      RL.delete('falha:' + usuario);
      r = await banChk(r);
      await ggPoe(G, M, r.uid);
      r = (await DB.update(r.uid, { visto: agora() })) || r;
      return { token: fazToken(r.uid, await sessNova(r.uid)), conta: await minha(r, true), ligou: true };
    }
    const v = M.get(G.sub);
    if (v) {
      let r = await contaDoToken(v.u).catch(() => null);
      if (r) {
        r = await banChk(r);
        r = (await DB.update(r.uid, { visto: agora() })) || r;
        return { token: fazToken(r.uid, await sessNova(r.uid)), conta: await minha(r, true) };
      }
      M.delete(G.sub); // a conta do jogo foi excluída: cria outra
    }
    // v310: o jogo novo pergunta antes de criar ("criar conta nova" ou "já tenho conta")
    if (b.pergunta && !b.criar) return { semConta: true, email: ggMascara(G.email) };
    // primeira vez: conta nova com usuário tirado do e-mail (a senha é sorteada; entra sempre pelo Google)
    let base = String(G.email.split('@')[0] || G.nome || 'jogador')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9_.]/g, '')
      .slice(0, 12);
    if (base.length < 3) base = (base + 'wbjog').slice(0, 6);
    let usuario = base;
    for (let i = 0; i < 25 && (await DB.byUser(usuario)); i++) usuario = base + Math.floor(1000 + Math.random() * 9000);
    const j = await API.registrar({ usuario, senha: crypto.randomBytes(18).toString('base64url'), nome: limpaTxt(b.nome, 14) || G.nome, perfil: b.perfil, stats: b.stats }, ip);
    M.set(G.sub, { u: j.conta.uid, e: G.email });
    await ggSalva();
    console.log('🟢 conta criada com Google', j.conta.uid, usuario);
    return Object.assign(j, { novo: true });
  },
  // v263/v285: DESAFIO DO TESTADOR. Cada dia diferente que a pessoa abre o jogo pelo app da Play
  // (com conta) conta 1 dia. Dia 3: Bandeirão WB · dia 7: avatar Pioneiro + 1500 moedas ·
  // dia 14: banner Pioneiro + 3000 moedas. O servidor guarda os dias e entrega os prêmios.
  async testador(b) {
    const r = await quem(b);
    if (estourou('tst:' + r.uid, 15, 600e3)) throw new Erro(429, 'Calma.');
    const precisa = TESTE_DIAS,
      ev = arr(r.eventos),
      dias = ev.filter((x) => String(x).startsWith('tst|')).map((x) => String(x).slice(4));
    const resp = (extra) => Object.assign({ ok: true, dias: dias.length, precisa, lista: dias.slice(-30), metas: [precisa, 7, 14], fim: TESTE_FIM }, extra);
    if (Date.now() > TESTE_FIM) return resp({ acabou: true });
    const hoje = diaBR(),
      patch = {};
    let novo = false;
    if (!dias.includes(hoje)) {
      dias.push(hoje);
      patch.eventos = ev.concat('tst|' + hoje);
      novo = true;
    }
    let pagos = arr(r.itens_pagos);
    const ganhou = [],
      moedas = [];
    const da = (chave, item, marca) => {
      if (marca && arr(patch.eventos || ev).includes(marca)) return false;
      if (pagos.includes(item) && !marca) return false;
      if (!pagos.includes(item)) pagos = pagos.concat(item);
      patch.itens_pagos = pagos;
      if (marca) patch.eventos = arr(patch.eventos || ev).concat(marca);
      ganhou.push(chave);
      return true;
    };
    if (dias.length >= precisa && !pagos.includes('e:bandeirao_wb')) {
      da('bandeirao', 'e:bandeirao_wb', null);
      patch.eventos = arr(patch.eventos || ev).concat('testador');
    }
    if (dias.length >= 7 && da('dia7', 'a:av_pioneiro', 'tst7')) moedas.push(1500);
    if (dias.length >= 14 && da('dia14', 'b:bn_pioneiro', 'tst14')) moedas.push(3000);
    if (!novo && !ganhou.length) return resp({ novo: false });
    const r2 = (await DB.update(r.uid, patch)) || Object.assign({}, r, patch);
    if (ganhou.includes('bandeirao'))
      await daPresente(r2, { tipo: 'msg', msg: '🏴 Valeu por testar o WorldBullet na Play Store! O Bandeirão WB, feito pelo criador do jogo, agora é seu pra sempre. Ele está no Cofre.' }, 'WorldBullet').catch(() => {});
    if (ganhou.includes('dia7')) await daPresente(r2, { tipo: 'moedas', n: 1500, msg: '🧪 Desafio do Testador: 7 dias! Avatar Pioneiro liberado no Cofre e 1500 moedas pra você.' }, 'WorldBullet').catch(() => {});
    if (ganhou.includes('dia14')) await daPresente(r2, { tipo: 'moedas', n: 3000, msg: '🏆 Desafio do Testador completo: 14 dias! Banner Pioneiro liberado no Cofre e 3000 moedas. Muito obrigado por testar o WorldBullet!' }, 'WorldBullet').catch(() => {});
    if (ganhou.length) console.log('🧪 testador', r.uid, r.nome, ganhou.join(', '), dias.length + ' dias');
    return resp({ novo, ganhou: ganhou.length ? ganhou : undefined, itensPagos: arr(r2.itens_pagos || pagos) });
  },
  // v285: feedback / bug mandado de dentro do jogo
  async feedback(b, ip) {
    const uid = leToken(b.token),
      chave = 'fb:' + (uid || ip || '?');
    if (estourou(chave, 4, 3600e3) || estourou('fbd:' + (uid || ip || '?'), 12, 864e5)) throw new Erro(429, 'Você já mandou bastante coisa. Valeu! Tente de novo mais tarde.');
    if (estourou('fb:tudo', 300, 3600e3)) throw new Erro(429, 'Muita gente mandando agora. Tente daqui a pouco.');
    const texto = limpaTxt(b.texto, 600);
    if (texto.length < 5) throw new Erro(400, 'Escreva um pouquinho mais (o que aconteceu?).');
    const tipo = ['bug', 'ideia', 'outro'].includes(b.tipo) ? b.tipo : 'outro',
      i = obj(b.info);
    const r = uid ? await DB.get(uid).catch(() => null) : null;
    const L = await fbCarrega();
    L.unshift({
      id: novoId(),
      q: Date.now(),
      tipo,
      texto,
      uid: r ? r.uid : null,
      nome: r ? r.nome : 'convidado',
      v: limpaTxt(i.v, 12),
      app: i.app ? 1 : 0,
      g: limpaTxt(i.g, 12),
      fps: n0(i.fps),
      mapa: limpaTxt(i.mapa, 24),
      modo: limpaTxt(i.modo, 24),
      tela: limpaTxt(i.tela, 16),
      ua: limpaTxt(i.ua, 140),
    });
    FB.lista = L.slice(0, 300);
    fbSalva();
    return { ok: true, msg: '✅ Recebido! Valeu por ajudar a melhorar o WorldBullet.' };
  },
  // v310: apelido da tela "Seja bem-vindo" (só conta nova, 1 vez, não gasta a troca grátis de nick)
  async nickInicial(b) {
    const r = await quem(b);
    if (estourou('ni:' + r.uid, 8, 600e3)) throw new Erro(429, 'Calma: tente de novo daqui a pouco.');
    const ev = arr(r.eventos);
    if (ev.includes('cria')) throw new Erro(403, 'O apelido inicial já foi escolhido. Use a troca de nick no perfil.');
    if (Date.now() - (Date.parse(r.criado || 0) || 0) > 86400e3) throw new Erro(403, 'Essa escolha é só pra conta nova. Use a troca de nick no perfil.');
    const novo = limpaTxt(b.nome, 14);
    if (novo.length < 3) throw new Erro(400, 'O nick precisa ter pelo menos 3 letras.');
    if (novo !== r.nome && !(await nomeLivre(novo, r.uid))) throw new Erro(409, 'Esse nick já é de outro jogador. Escolha outro.');
    const perfil = Object.assign({}, r.perfil || {}, { name: novo });
    await DB.update(r.uid, { nome: novo, perfil, eventos: ev.concat('cria') });
    return { ok: true, nome: novo };
  },
  // v151: trocar o nick (1 troca grátis por conta; o nick não pode ser de outra pessoa)
  async trocarNome(b) {
    const r = await quem(b);
    if (estourou('nm:' + r.uid, 8, 600e3)) throw new Erro(429, 'Calma: tente de novo daqui a pouco.');
    const novo = limpaTxt(b.nome, 14);
    if (novo.length < 3) throw new Erro(400, 'O nick precisa ter pelo menos 3 letras.');
    if (novo === r.nome) return { ok: true, nome: r.nome, nomeTroca: r.admin ? 99 : Math.max(0, 1 - nomeTrocas(r)) };
    if (!r.admin && nomeTrocas(r) >= 1) throw new Erro(403, 'Você já usou sua troca de nick grátis.');
    if (!(await nomeLivre(novo, r.uid))) throw new Erro(409, 'Esse nick já é de outro jogador. Escolha outro.');
    const perfil = Object.assign({}, r.perfil || {}, { name: novo });
    const eventos = r.admin ? arr(r.eventos) : arr(r.eventos).concat('nm');
    await DB.update(r.uid, { nome: novo, perfil, eventos });
    return { ok: true, nome: novo, nomeTroca: r.admin ? 99 : Math.max(0, 1 - nomeTrocas({ eventos })) };
  },
  async online(b) {
    const r = await quem(b);
    if (estourou('ol:' + r.uid, 20, 60e3)) throw new Erro(429, 'Calma, espere um pouquinho para atualizar.');
    const ids = [...porConta.keys()].filter((u) => u !== r.uid && porConta.get(u) && porConta.get(u).size);
    const total = ids.length;
    // quem está no lobby primeiro (dá pra chamar), depois quem está jogando
    ids.sort((a, b) => (onlineDe(a).st === 'play') - (onlineDe(b).st === 'play'));
    const L = await DB.onlineInfo(ids.slice(0, 80));
    const am = new Set(arr(r.amigos)),
      en = new Set(arr(r.enviados)),
      pe = new Set(arr(r.pedidos));
    const jog = L.filter((x) => x && !x.banido && !(x.oculto === true || x.oculto === 'true'))
      .map((x) => {
        const o = onlineDe(x.uid) || { st: 'lobby' };
        return { uid: x.uid, nome: x.nome, vf: x.vf | 0, av: pfCampo(x, 'av'), bn: pfCampo(x, 'bn'), ch: pfCampo(x, 'ch'), tt: pfCampo(x, 'tt'), st: o.st, rp: n0(x.rp), st4: n0(x.st4), rel: am.has(x.uid) ? 'amigo' : en.has(x.uid) ? 'enviado' : pe.has(x.uid) ? 'pediu' : '' };
      })
      .sort((a, b) => (a.st === 'play') - (b.st === 'play') || (b.vf | 0) - (a.vf | 0) || b.rp - a.rp)
      .slice(0, 60);
    return { jogadores: jog, total };
  },
  async jogador(b) {
    let a;
    try {
      a = await alvo(String(b.uid || '').replace(/\D/g, ''));
    } catch (e) {
      if (e.sit) return { situacao: Object.assign({ uid: String(b.uid || '').replace(/\D/g, '') }, e.sit) }; // v158: excluída / não existe
      throw e;
    }
    // v141: ficha pública (perfil): só números do jogo, nada pessoal
    const st = a.stats && typeof a.stats === 'object' ? a.stats : {},
      ficha = {};
    for (const k of ['kills', 'matches', 'wins', 'best', 'rp', 'st4', 'dmg', 'hs', 'top10', 'likes', 'nvxp', 'nvV', 'tmp', 'rpEsc']) if (typeof st[k] === 'number' && isFinite(st[k])) ficha[k] = st[k]; // v202: tmp/rpEsc
    for (const k of ['rk', 'rk4']) if (st[k] && typeof st[k] === 'object') ficha[k] = { m: n0(st[k].m), w: n0(st[k].w), k: n0(st[k].k), peak: n0(st[k].peak) }; // v171: ranqueado
    // v233/v234: medalhas (Mestre/Lenda por temporada) — junta o que o jogo guardou, os títulos de
    // temporadas passadas e a patente da temporada atual (assim aparece até pra quem ainda não atualizou)
    {
      const md = {},
        poe = (t, k, ti) => {
          t = String(t);
          if (!/^\d{1,4}$/.test(t) || ti < 5) return;
          md[t] = md[t] || {};
          md[t][k] = Math.max(md[t][k] | 0, ti);
        };
      const sm = st.med && typeof st.med === 'object' && !Array.isArray(st.med) ? st.med : {};
      Object.keys(sm)
        .slice(-60)
        .forEach((t) => {
          const v = obj(sm[t]);
          poe(t, 'br', Math.min(6, n0(v.br)));
          poe(t, 'cs', Math.min(6, n0(v.cs))); // v339: Lenda do 4v4 também vale
        });
      arr((a.perfil || {}).titulos).forEach((tt) => {
        const m = /^t(\d)_(\d+)$/.exec(String(tt));
        if (m) poe(m[2], 'br', Math.min(6, +m[1]));
      });
      if (n0(st.tmp) === tmpAtual() && st.rpEsc === 2) {
        const rp = Math.max(n0(st.rp), n0(st.speak)),
          ti = rp >= 3800 ? 6 : rp >= 3000 ? 5 : 0,
          s4 = Math.max(n0(st.st4), n0(st.speak4));
        poe(tmpAtual(), 'br', ti);
        if (s4 >= 77) poe(tmpAtual(), 'cs', s4 >= 127 ? 6 : 5); // v246: Lenda do 4v4 = 50 estrelas no Mestre
      }
      if (Object.keys(md).length) ficha.med = md;
    }
    const bi = banInfo(a);
    // v171: perfil completo (frase do perfil e guilda)
    const pf = a.perfil && typeof a.perfil === 'object' ? a.perfil : {},
      sig = typeof pf.sig === 'string' ? limpaTxt(pf.sig, 60) : '';
    let gd = null;
    try {
      await guildasCache();
      if (a.guilda && GC.by[a.guilda]) gd = { tag: GC.by[a.guilda].tag, nome: GC.by[a.guilda].nome };
    } catch (e) {}
    // v310: roupas que a pessoa está usando (só o que ela tem de verdade)
    let roupas = [];
    try {
      const tem = new Set(arr(pf.owned).map(String).concat(arr(a.itens_pagos).filter((x) => typeof x === 'string' && x.startsWith('r:')).map((x) => x.slice(2))));
      const R = pf.roupa && typeof pf.roupa === 'object' && !Array.isArray(pf.roupa) ? pf.roupa : {};
      roupas = Object.values(R)
        .filter((x) => typeof x === 'string' && /^[a-z]_[a-z0-9_]{1,20}$/.test(x) && (tem.has(x) || !(x in PRECO || ('r:' + x) in ITENS_D || SKIN_ID.test(x) || LD_ID.test(x))))
        .slice(0, 6);
    } catch (e) {}
    return { jogador: Object.assign(publico(a), { ficha, sig, roupas, guilda: gd, criado: a.criado || null, suspensa: bi ? { perm: !bi.ate } : null }) }; // v158
  },
  // v143: curtir o perfil de alguém (1 vez por dia cada um)
  async curtir(b) {
    const r = await quem(b);
    if (estourou('lk:' + r.uid, 30, 60e3)) throw new Erro(429, 'Calma aí, muitas curtidas seguidas.');
    const a = await alvo(String(b.uid || '').replace(/\D/g, ''));
    if (a.uid === r.uid) throw new Erro(400, 'Não dá pra curtir o próprio perfil 😅');
    const dia = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10),
      chave = 'lk|' + a.uid + '|' + dia,
      ev = arr(r.eventos);
    if (ev.includes(chave)) return { ok: false, msg: 'Você já curtiu ' + a.nome + ' hoje. Volte amanhã!', likes: n0((a.stats || {}).likes) };
    // guarda só as curtidas de hoje (as velhas saem)
    await DB.update(r.uid, { eventos: ev.filter((x) => !(typeof x === 'string' && x.startsWith('lk|') && !x.endsWith('|' + dia))).concat(chave) });
    const n = n0((a.stats || {}).likes) + 1;
    await DB.update(a.uid, { stats: Object.assign({}, a.stats || {}, { likes: n }) });
    avisa(a.uid, { t: 'ct', like: { nome: r.nome } });
    return { ok: true, msg: '👍 Você curtiu ' + a.nome + '!', likes: n };
  },
  async amigos(b) {
    const r = await quem(b),
      ac = String(b.acao || '');
    if (estourou('am:' + r.uid, 40, 60e3)) throw new Erro(429, 'Calma aí, muitas ações seguidas.');
    const a = await alvo(String(b.uid || ''));
    if (a.uid === r.uid) throw new Erro(400, 'Esse é o seu próprio ID 😅');
    let msg = '';
    if (ac === 'pedir' && bloqueou(a, r.uid)) msg = 'Pedido enviado!'; // v141: a pessoa te bloqueou: não chega nada
    else if (ac === 'pedir') {
      if (arr(r.amigos).includes(a.uid)) msg = 'Vocês já são amigos.';
      else if (arr(r.pedidos).includes(a.uid)) return API.amigos(Object.assign({}, b, { acao: 'aceitar' }));
      else {
        if (arr(r.amigos).length >= 100) throw new Erro(400, 'Você chegou no limite de 100 amigos.');
        await DB.update(a.uid, { pedidos: com(a.pedidos, r.uid, 50) });
        await DB.update(r.uid, { enviados: com(r.enviados, a.uid, 50) });
        avisa(a.uid, { t: 'ct', pedido: { uid: r.uid, nome: r.nome } });
        msg = 'Pedido enviado para ' + a.nome + '!';
      }
    } else if (ac === 'aceitar') {
      if (!arr(r.pedidos).includes(a.uid)) throw new Erro(400, 'Esse pedido não existe mais.');
      await DB.update(r.uid, { pedidos: sem(r.pedidos, a.uid), enviados: sem(r.enviados, a.uid), amigos: com(r.amigos, a.uid, 100) });
      await DB.update(a.uid, { enviados: sem(a.enviados, r.uid), pedidos: sem(a.pedidos, r.uid), amigos: com(a.amigos, r.uid, 100) });
      avisa(a.uid, { t: 'ct', aceito: { uid: r.uid, nome: r.nome } });
      msg = 'Agora você e ' + a.nome + ' são amigos!';
    } else if (ac === 'recusar' || ac === 'cancelar') {
      await DB.update(r.uid, { pedidos: sem(r.pedidos, a.uid), enviados: sem(r.enviados, a.uid) });
      await DB.update(a.uid, { pedidos: sem(a.pedidos, r.uid), enviados: sem(a.enviados, r.uid) });
      avisa(a.uid, { t: 'ct' });
    } else if (ac === 'remover') {
      await DB.update(r.uid, { amigos: sem(r.amigos, a.uid) });
      await DB.update(a.uid, { amigos: sem(a.amigos, r.uid) });
      avisa(a.uid, { t: 'ct' });
      msg = a.nome + ' saiu da sua lista.';
    } else throw new Erro(400, 'Ação desconhecida.');
    return { msg, conta: await minha(await DB.get(r.uid)) };
  },
  // v247: sugestões de amigos (aba ➕ POR ID): amigos dos seus amigos primeiro, depois quem está online e quem jogou há pouco
  async amigos_sugestoes(b) {
    const r = await quem(b);
    if (estourou('sg:' + r.uid, 20, 60e3)) throw new Erro(429, 'Calma, espere um pouco.');
    if (!SUG.rows || Date.now() - SUG.t > 120e3) {
      if (!SUG.p)
        SUG.p = DB.sugestoes()
          .then((rows) => {
            SUG.rows = Array.isArray(rows) ? rows : [];
            SUG.t = Date.now();
          })
          .catch(() => {})
          .finally(() => (SUG.p = null));
      await SUG.p;
    }
    const rows = SUG.rows || [],
      por = new Map(rows.map((x) => [x.uid, x])),
      meus = arr(r.amigos),
      fora = new Set([r.uid].concat(meus, arr(r.pedidos), arr(r.enviados), arr((r.perfil || {}).bloq))),
      comum = new Map();
    for (const f of meus) {
      const fr = por.get(f);
      if (fr) for (const u of arr(fr.amigos)) if (!fora.has(u)) comum.set(u, (comum.get(u) || 0) + 1);
    }
    const ok = (x) => x && x.nome && !x.banido && !fora.has(x.uid) && !(Array.isArray(x.bloq) && x.bloq.includes(r.uid));
    // v249: mistura online e offline e, ao atualizar, mostra outras contas (pula as que já apareceram)
    const pula = new Set(arr(b.pula).slice(0, 300).map(String)),
      todos = rows.filter(ok).map((x) => ({ x, c: comum.get(x.uid) || 0, on: !!onlineDe(x.uid) && !x.oculto }));
    let base = todos.filter((o) => !pula.has(o.x.uid));
    if (base.length < 8) base = todos; // já viu quase todo mundo: começa de novo
    const embaralha = (A) => {
      for (let i = A.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [A[i], A[j]] = [A[j], A[i]];
      }
      return A;
    };
    const C = base.filter((o) => o.c > 0).sort((a, c) => c.c - a.c || c.on - a.on),
      ON = embaralha(base.filter((o) => !o.c && o.on)),
      OFF = embaralha(base.filter((o) => !o.c && !o.on).slice(0, 150)); // os 150 vistos por último, em ordem sorteada
    const out = C.slice(0, 8),
      vagas = 20 - out.length,
      nOff = Math.min(OFF.length, Math.max(Math.ceil(vagas * 0.4), vagas - ON.length)); // sempre tem offline também
    out.push(...ON.slice(0, vagas - nOff), ...OFF.slice(0, nOff));
    for (const o of C.slice(8).concat(ON, OFF)) if (out.length < 20 && !out.includes(o)) out.push(o);
    const L = out.map(({ x, c, on }) => ({ uid: x.uid, nome: x.nome, vf: x.vf | 0, on, av: x.av || null, bn: x.bn || null, ch: x.ch || null, visto: x.visto || null, comum: c }));
    return { sugestoes: L };
  },
  async convidar(b) {
    const r = await quem(b);
    if (estourou('cv:' + r.uid, 20, 60e3)) throw new Erro(429, 'Muitos convites seguidos. Espere um pouco.');
    if (!okCode(b.sala)) throw new Erro(400, 'Sala inválida.');
    if (!arr(r.amigos).includes(String(b.uid))) throw new Erro(403, 'Só dá para convidar amigos.');
    if (!onlineDe(String(b.uid))) throw new Erro(409, 'Seu amigo não está online agora.');
    avisa(String(b.uid), { t: 'conv', id: novoId(), de: { uid: r.uid, nome: r.nome, vf: r.vf | 0 }, sala: b.sala });
    return { ok: true };
  },
  async ranking(b) {
    await carregaRank();
    await guildasCache();
    const uid = leToken(b.token),
      top = (A) => A.slice(0, 100).map((r) => Object.assign({}, r, { on: !!onlineDe(r.uid), tag: gTag(r.g) })),
      pos = (A) => (uid ? A.findIndex((r) => r.uid === uid) + 1 : 0);
    return { br: top(RANK.br), cs: top(RANK.cs), eu: uid ? { br: pos(RANK.br), cs: pos(RANK.cs) } : null, total: RANK.br.length, t: RANK.t, temp: tmpAtual(), fim: tmpFim() }; // v202
  },
  // v169: apagar uma mensagem/presente do correio
  async correio_apagar(b) {
    const r = await quem(b),
      cx = arr(r.caixa),
      ids = b.id === '*' ? null : [String(b.id || '')];
    const fica = cx.filter((x) => x && (x.tipo === 'dm' || x.tipo === 'lenda' || (ids && !ids.includes(String(x.id))))); // v334: diamante não vai pro lixo
    if (fica.length !== cx.length) await DB.update(r.uid, { caixa: fica });
    return { ok: true, caixa: caixaValida(fica) };
  },
  async resgatar(b) {
    const r0 = await quem(b);
    // v334: um resgate por vez na mesma fila dos diamantes (dois toques juntos não entregam em dobro)
    return filaDm(r0.uid, async () => {
    const r = (await DB.get(r0.uid)) || r0,
      cx = caixaValida(r.caixa),
      pega = b.id === '*' ? cx : cx.filter((x) => x.id === b.id);
    if (!pega.length) return { itens: [] };
    const patchCx = { caixa: cx.filter((x) => !pega.includes(x)) },
      skG = pega.filter((x) => x.tipo === 'item' && (skDe(x.cat + ':' + x.item) || (x.cat === 'r' && 'r:' + x.item in ITENS_D))).map((x) => x.cat + ':' + x.item);
    const ldG = pega.filter((x) => x.tipo === 'lenda' && /^(br|cs)$/.test(x.m) && +x.tp >= 1).flatMap((x) => ldKeys(x.m, +x.tp)); // v339
    if (skG.length || ldG.length) patchCx.itens_pagos = [...new Set(arr(r.itens_pagos).concat(skG, ldG))]; // v327
    for (const c of ldG.length ? porConta.get(r.uid) || [] : []) c.ld = (c.ld || new Set()).add(ldG[0].slice(2)), ldG.forEach((k) => c.ld.add(k.slice(2)));
    // v334: diamante que o Criador mandou: entra no saldo ao coletar, uma vez só por presente
    const jaDm = new Set(arr(r.eventos).filter((x) => String(x).startsWith('dmc:'))),
      dms = pega.filter((x) => x.tipo === 'dm' && !jaDm.has('dmc:' + x.id)),
      dm = dms.reduce((t, x) => t + n0(x.n), 0);
    if (dm) {
      patchCx.diamantes = n0(r.diamantes) + dm;
      patchCx.eventos = evCorta(arr(r.eventos).filter((x) => !jaDm.has(x)).concat([...jaDm].slice(-8), dms.map((x) => 'dmc:' + x.id)), 200);
    }
    const r2 = await DB.update(r.uid, patchCx);
    const mo = pega.reduce((t, x) => t + (x.tipo === 'moedas' ? n0(x.n) : 0), 0);
    if (mo) PRESENTE_MOEDAS.set(r.uid, (PRESENTE_MOEDAS.get(r.uid) || 0) + mo);
    const its = pega.filter((x) => x.tipo === 'item').map((x) => String(x.item)); // v266: item de presente não conta como "comprado"
    if (its.length) PRESENTE_ITENS.set(r.uid, (PRESENTE_ITENS.get(r.uid) || []).concat(its).slice(-60));
    // v233: pontos do ranqueado e estrelas de presente
    const pr = pega.reduce((t, x) => t + (x.tipo === 'rp' ? n0(x.n) : 0), 0),
      ps = pega.reduce((t, x) => t + (x.tipo === 'st4' ? n0(x.n) : 0), 0);
    if (pr || ps) {
      const q = PRESENTE_PONTOS.get(r.uid) || {};
      PRESENTE_PONTOS.set(r.uid, { rp: n0(q.rp) + pr, st4: n0(q.st4) + ps });
    }
    const sai = dm ? { itens: pega, diamantes: n0((r2 || patchCx).diamantes) } : { itens: pega };
    if (ldG.length) sai.itensPagos = patchCx.itens_pagos;
    return sai;
    });
  },
  // ---------- loja de diamantes ----------
  async loja(b) {
    const uid = leToken(b.token);
    const r = uid ? await contaDoToken(uid).catch(() => null) : null;
    let jaComprou = [];
    if (r && GP_OK)
      try {
        jaComprou = [...new Set((await XB.p.lista(uid)).filter((q) => q.status === 'pago').map((q) => q.pacote))];
      } catch (e) {}
    return { aviso: await avisoLobby(), ligada: MP_OK, play: GP_OK, conta: uid && r ? gpConta(uid) : '', bonusDm: GP_OK ? await dmBonusPct() : 0, jaComprou, oferta: r ? await ofEstado(uid, !!b.app) : null, agora: Date.now(), pacotes: PACOTES.map((p) => Object.assign({ total: p.d + p.bonus }, p)), itens: await lojaItens(), diamantes: r ? n0(r.diamantes) : 0, itensPagos: r ? arr(r.itens_pagos) : [], idade: r ? r.idade || null : null };
  },
  async idade(b) {
    const r = await quem(b),
      t = b.tipo === '18' ? '18' : b.tipo === 'resp' ? 'resp' : null;
    if (!t) throw new Erro(400, 'Escolha uma opção.');
    await DB.update(r.uid, { idade: t });
    return { ok: true, idade: t };
  },
  async comprar(b, ip, req) {
    const r = await quem(b);
    if (!MP_OK) throw new Erro(503, 'A loja ainda não foi aberta pelo Criador.');
    if (!r.idade) throw new Erro(403, 'Confirme sua idade antes de comprar.');
    const pk = pacoteDe(String(b.pacote || ''));
    if (!pk) throw new Erro(400, 'Pacote inválido.');
    if (estourou('cp:' + r.uid, 8, 600e3)) throw new Erro(429, 'Muitos pedidos seguidos. Espere uns minutos.');
    const base = siteBase(req),
      metodo = b.metodo === 'cartao' ? 'cartao' : 'pix',
      id = 'p' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
      titulo = 'WorldBullet · ' + (pk.d + pk.bonus) + ' diamantes';
    await XB.p.insert({ id, uid: r.uid, pacote: pk.id, diamantes: pk.d + pk.bonus, valor: pk.preco, metodo, status: 'aberto', criado: agora() });
    const notif = base ? base + '/mp/webhook' : undefined;
    try {
      if (metodo === 'pix') {
        const pg = await mp(
          'POST',
          '/v1/payments',
          {
            transaction_amount: pk.preco,
            description: titulo,
            payment_method_id: 'pix',
            external_reference: id,
            notification_url: notif,
            date_of_expiration: new Date(Date.now() + 45 * 60e3 - 3 * 3600e3).toISOString().replace('Z', '-03:00'), // v156: 45 min (o mínimo aceito é 30)
            payer: { email: 'jogador' + r.uid + '@worldbullet.app', first_name: limpaTxt(r.nome, 30) || 'Jogador' }, // v156: e-mail do jogo (se for o mesmo da conta que recebe, o Pix é recusado)
          },
          id,
        );
        const td = (pg && pg.point_of_interaction && pg.point_of_interaction.transaction_data) || {};
        await XB.p.update(id, { mp_id: String(pg.id) });
        return { pedido: id, metodo, qr: td.qr_code || '', qr64: td.qr_code_base64 || '', link: td.ticket_url || '', valor: pk.preco, diamantes: pk.d + pk.bonus, expira: Date.now() + 45 * 60e3 };
      }
      const pref = await mp(
        'POST',
        '/checkout/preferences',
        {
          items: [{ id: pk.id, title: titulo, quantity: 1, currency_id: 'BRL', unit_price: pk.preco }],
          external_reference: id,
          notification_url: notif,
          back_urls: base ? { success: base + '/?compra=ok', pending: base + '/?compra=espera', failure: base + '/?compra=erro' } : undefined,
          auto_return: base ? 'approved' : undefined,
          payment_methods: { excluded_payment_types: [{ id: 'ticket' }] },
        },
        id,
      );
      return { pedido: id, metodo, link: pref.init_point, valor: pk.preco, diamantes: pk.d + pk.bonus };
    } catch (e) {
      console.warn('mercadopago criar', e.message);
      await XB.p.update(id, { status: 'erro' });
      const motivo = mpMotivo(e);
      PAG_ERRO = { quando: agora(), metodo, motivo };
      throw new Erro(503, r.admin ? '⚠️ (só você vê) ' + motivo : 'O pagamento não abriu agora. Tente de novo em instantes.');
    }
  },
  // v301: convite com recompensa
  async convInfo(b) {
    const r = await quem(b),
      M = await convMapa();
    let feitos = 0,
      pagos = 0;
    for (const c of M.values()) if (c.de === r.uid) {
      feitos++;
      if (c.pago) pagos++;
    }
    const meu = M.get(r.uid),
      idade = Date.now() - (Date.parse(r.criado) || 0);
    return {
      codigo: r.nome,
      feitos,
      pagos,
      max: CONV.MAX,
      premioNovo: CONV.PREMIO_NOVO,
      premioDm: CONV.PREMIO_DM,
      partidas: CONV.PARTIDAS,
      usei: meu ? { de: meu.deNome || '', pago: !!meu.pago } : null,
      podeUsar: !meu && idade < 7 * 864e5 && n0(obj(r.stats).matches) < 10,
    };
  },
  async erro(b, ip) {
    // sem conta: qualquer aparelho pode avisar que o jogo deu erro ou fechou
    if (estourou('er:' + ip, 14, 600e3)) return { ok: true };
    const M = await errMapa(),
      dia = diaBR(),
      D = (M.d[dia] = M.d[dia] || { abriu: 0, erro: 0, queda: 0, grafico: 0 });
    const dias = Object.keys(M.d).sort();
    while (dias.length > 21) delete M.d[dias.shift()];
    if (b.tp === 'abriu') {
      D.abriu++;
      errSalva();
      return { ok: true };
    }
    if (!Object.prototype.hasOwnProperty.call(ERR_TP, b.tp)) throw new Erro(400, 'Tipo inválido.');
    D[b.tp] = (D[b.tp] || 0) + 1;
    const msg = limpaTxt(b.msg, 180) || '?',
      onde = limpaTxt(b.onde, 120),
      k = b.tp + '|' + msg + '|' + onde;
    let x = M.l.get(k);
    if (!x) {
      if (M.l.size >= 160) {
        // cheio: sai o que aconteceu menos vezes (e há mais tempo)
        let pior = null;
        for (const [kk, v] of M.l) if (!pior || v.n < pior[1].n || (v.n === pior[1].n && v.t2 < pior[1].t2)) pior = [kk, v];
        if (pior) M.l.delete(pior[0]);
      }
      x = { tp: b.tp, msg, onde, n: 0, t1: Date.now(), ap: {}, fase: {}, q: {} };
      M.l.set(k, x);
    }
    x.n++;
    x.t2 = Date.now();
    x.v = Math.min(9999, n0(b.v));
    errSoma(x.ap, limpaTxt(b.ap, 60), 12);
    errSoma(x.fase, limpaTxt(b.fase, 16), 8);
    errSoma(x.q, limpaTxt(b.q, 12), 6);
    errSalva();
    return { ok: true };
  },
  async virada(b) {
    let pegou = false;
    if (b.token)
      try {
        const r = await quem(b);
        pegou = !!(await vrMapa()).get(r.uid);
      } catch (e) {}
    return { agora: Date.now(), ini: VIRADA.ini, fim: VIRADA.fim, naHora: VIRADA.naHora, pegou, dm: VIRADA.dm, moedas: VIRADA.moedas };
  },
  async viradaPegar(b) {
    const r = await quem(b),
      ag = Date.now();
    if (ag < VIRADA.ini) throw new Erro(409, 'O presente só abre à meia-noite do dia 1º! 🎆');
    if (ag >= VIRADA.fim) throw new Erro(409, 'O presente da virada já acabou.');
    if (estourou('vr:' + r.uid, 8, 600e3)) throw new Erro(429, 'Calma: muitas tentativas.');
    if (VRS.tr.has(r.uid)) throw new Erro(409, 'Já estou abrindo o seu presente…');
    const M = await vrMapa();
    if (M.get(r.uid)) throw new Erro(409, 'Você já abriu o seu presente da virada 🎁');
    VRS.tr.add(r.uid);
    try {
      const naHora = ag < VIRADA.ini + VIRADA.naHora; // abriu na primeira meia hora: ganha o banner "Eu tava lá"
      M.set(r.uid, ag);
      await vrSalva();
      await filaDm(r.uid, async () => {
        const x = await DB.get(r.uid);
        if (x) await DB.update(r.uid, { diamantes: n0(x.diamantes) + VIRADA.dm });
        return true;
      });
      const x = await DB.get(r.uid),
        de = 'WorldBullet 🎆',
        t = Date.now();
      const caixa = arr(x.caixa)
        .concat(
          { id: novoId(), de, t, tipo: 'moedas', n: VIRADA.moedas, msg: '🎆 Feliz 2027! Valeu por virar o ano com a gente.' },
          { id: novoId(), de, t, tipo: 'item', cat: 'a', item: 'av_brinde27', nome: 'Brinde 2027' },
          naHora ? { id: novoId(), de, t, tipo: 'item', cat: 'b', item: 'bn_tavala27', nome: 'Eu tava lá 2027' } : [],
        )
        .filter(cxCabe);
      await DB.update(r.uid, { caixa });
      avisa(r.uid, { t: 'ct' });
      console.log('🎆 presente da virada', r.uid, naHora ? '(na hora)' : '');
      return { ok: true, dm: VIRADA.dm, moedas: VIRADA.moedas, naHora, diamantes: n0(((await DB.get(r.uid)) || {}).diamantes) };
    } finally {
      VRS.tr.delete(r.uid);
    }
  },
  async natal(b) {
    let pegou = false;
    if (b.token)
      try {
        const r = await quem(b);
        pegou = !!(await ntMapa()).get(r.uid);
      } catch (e) {}
    return { agora: Date.now(), ini: NATAL.ini, fim: NATAL.fim, pegou, dm: NATAL.dm, moedas: NATAL.moedas };
  },
  async natalPegar(b) {
    const r = await quem(b),
      ag = Date.now();
    if (ag < NATAL.ini) throw new Erro(409, 'O presente só abre à meia-noite do dia 25! 🎄');
    if (ag >= NATAL.fim) throw new Erro(409, 'O evento de Natal já acabou.');
    if (estourou('nt:' + r.uid, 8, 600e3)) throw new Erro(429, 'Calma: muitas tentativas.');
    if (NTS.tr.has(r.uid)) throw new Erro(409, 'Já estou abrindo o seu presente…');
    const M = await ntMapa();
    if (M.get(r.uid)) throw new Erro(409, 'Você já abriu o seu presente de Natal 🎁');
    NTS.tr.add(r.uid);
    try {
      M.set(r.uid, ag);
      await ntSalva();
      await filaDm(r.uid, async () => {
        const x = await DB.get(r.uid);
        if (x) await DB.update(r.uid, { diamantes: n0(x.diamantes) + NATAL.dm });
        return true;
      });
      const x = await DB.get(r.uid),
        de = 'Papai Noel 🎅',
        t = Date.now();
      const caixa = arr(x.caixa)
        .concat(
          { id: novoId(), de, t, tipo: 'moedas', n: NATAL.moedas, msg: '🎄 Feliz Natal! Presente do WorldBullet.' },
          { id: novoId(), de, t, tipo: 'item', cat: 'a', item: 'av_gorro26', nome: 'Gorro de Natal 2026' },
          { id: novoId(), de, t, tipo: 'item', cat: 'b', item: 'bn_feliz_natal26', nome: 'Feliz Natal 2026' },
        )
        .filter(cxCabe);
      await DB.update(r.uid, { caixa });
      avisa(r.uid, { t: 'ct' });
      console.log('🎄 presente de Natal', r.uid);
      return { ok: true, dm: NATAL.dm, moedas: NATAL.moedas, diamantes: n0(((await DB.get(r.uid)) || {}).diamantes) };
    } finally {
      NTS.tr.delete(r.uid);
    }
  },
  async convUsar(b) {
    const r = await quem(b);
    if (estourou('cv:' + r.uid, 8, 600e3)) throw new Erro(429, 'Calma: muitas tentativas.');
    const M = await convMapa();
    if (M.get(r.uid)) throw new Erro(409, 'Você já usou um código de convite.');
    if (Date.now() - (Date.parse(r.criado) || 0) > 7 * 864e5 || n0(obj(r.stats).matches) >= 10) throw new Erro(409, 'O código de convite é só pra quem acabou de chegar no jogo.');
    const cod = limpaTxt(b.codigo, 24).replace(/^@/, '');
    if (!cod) throw new Erro(400, 'Digite o código do seu amigo.');
    let de = null;
    {
      const L = arr(await DB.byNome(cod).catch(() => [])),
        x = L.find((q) => String(q.nome || '').toLowerCase() === cod.toLowerCase()) || null;
      if (x) de = await DB.get(x.uid);
      if (!de) de = await DB.byUser(cod.toLowerCase()).catch(() => null);
      if (!de && /^\d{6}$/.test(cod)) de = await DB.get(cod).catch(() => null); // o ID de 6 números também vale
    }
    if (!de) throw new Erro(404, 'Não achei ninguém com esse código. Confira com o seu amigo.');
    if (de.uid === r.uid) throw new Erro(400, 'Esse é o seu próprio código 😅');
    let n = 0;
    for (const c of M.values()) if (c.de === de.uid) n++;
    if (n >= CONV.MAX) throw new Erro(409, 'Esse amigo já chegou no limite de convites.');
    M.set(r.uid, { de: de.uid, deNome: de.nome, t: Date.now(), pago: 0 });
    convSalva();
    await daPresente(r, { tipo: 'moedas', n: CONV.PREMIO_NOVO, msg: '🤝 Bem-vindo! Presente por entrar com o convite de ' + de.nome + '.' }, 'WorldBullet');
    const de2 = await DB.get(de.uid);
    if (de2) await daPresente(de2, { tipo: 'msg', msg: '🤝 ' + r.nome + ' entrou com o seu convite! Quando jogar ' + CONV.PARTIDAS + ' partidas, você ganha ' + CONV.PREMIO_DM + ' 💎.' }, 'WorldBullet').catch(() => {});
    convPagaSeDer(r, obj(r.stats).matches);
    return { ok: true, de: de.nome, premio: CONV.PREMIO_NOVO };
  },
  // v293: links pra virar testador do app (o Criador cola o link do Grupo do Google no painel)
  async testeLinks() {
    const x = (await XB.c.get('testelinks').catch(() => null)) || {};
    return { grupo: String(x.grupo || ''), teste: 'https://play.google.com/apps/testing/' + GP_PACOTE, loja: 'https://play.google.com/store/apps/details?id=' + GP_PACOTE };
  },
  // v290: compra feita pelo Google Play no app → confere no Google, entrega os diamantes e consome a compra
  async playCompra(b) {
    const r = await quem(b);
    if (!GP_OK) throw new Erro(503, 'A loja do Google Play ainda não foi ligada no servidor.');
    const prod = String(b.produto || ''),
      ehOferta = prod === OFERTA.id,
      pk = ehOferta ? OFERTA : pacoteDe(prod),
      tok = String(b.compra || ''); // o token da compra do Google (b.token é a sessão da conta)
    if (!pk) throw new Erro(400, 'Pacote inválido.');
    if (!/^[A-Za-z0-9._\-]{20,900}$/.test(tok)) throw new Erro(400, 'Compra inválida.');
    if (estourou('gp:' + r.uid, 30, 600e3)) throw new Erro(429, 'Muitas tentativas seguidas. Espere uns minutos.');
    const id = gpPedId(tok),
      saldo = async () => n0(((await DB.get(r.uid)) || {}).diamantes);
    let ped = await XB.p.get(id);
    if (ped && ped.uid !== r.uid) throw new Erro(409, 'Essa compra pertence a outra conta do jogo.');
    if (ped && ped.status === 'pago') {
      gpConsome(pk.id, tok); // já entregou: só garante que foi consumida
      return { ok: true, ja: true, n: 0, diamantes: await saldo() };
    }
    if (ped && ped.status === 'estornado') throw new Erro(409, 'Essa compra foi reembolsada.');
    let c;
    try {
      c = await gp('GET', '/purchases/products/' + enc(pk.id) + '/tokens/' + enc(tok));
    } catch (e) {
      console.warn('play conferir', e.message);
      if (e.status === 400 || e.status === 404 || e.status === 410) throw new Erro(400, 'O Google não reconheceu essa compra.');
      GP_ERRO = { quando: agora(), motivo: gpMotivo(e) };
      throw new Erro(503, r.admin ? '⚠️ (só você vê) ' + gpMotivo(e) : 'Não deu pra conferir a compra agora. Ela fica guardada no Google — abra a loja de novo daqui a pouco que os diamantes caem.');
    }
    if (!c) throw new Erro(503, 'O Google não respondeu. Tente de novo.');
    if (c.purchaseState === 2) return { pendente: true };
    if (c.purchaseState !== 0) throw new Erro(400, 'Essa compra foi cancelada.');
    if (c.obfuscatedExternalAccountId && c.obfuscatedExternalAccountId !== gpConta(r.uid)) throw new Erro(403, 'Essa compra foi feita em outra conta do jogo. Entre nela para receber os diamantes.');
    if (c.consumptionState === 1 && !ped) throw new Erro(409, 'Essa compra já foi usada.');
    if (c.productId && c.productId !== pk.id) throw new Erro(400, 'Compra inválida.');
    const teste = c.purchaseType === 0; // compra de testador de licença (não cobra de verdade)
    let extra = 0,
      oferEnt = null;
    if (!ped && ehOferta) {
      // v291: a oferta só vale se estava liberada pra essa conta na hora da compra (e só 1 vez)
      const e = (await ofMapa()).get(r.uid),
        t = +c.purchaseTimeMillis || Date.now();
      if (!e || t < e.ini - 60e3 || t > e.fim + 15 * 60e3) throw new Erro(403, 'Essa oferta não estava liberada pra sua conta. O Google devolve o dinheiro sozinho em até 3 dias.');
      if (e.comprou && e.comprou >= e.ini) throw new Erro(409, 'Você já pegou essa oferta. O Google devolve o dinheiro dessa compra repetida em até 3 dias.');
      if (OFS.trava.has(r.uid)) throw new Erro(429, 'Calma, já estamos entregando a oferta. Tente de novo em instantes.');
      oferEnt = e;
    } else if (!ped) {
      // v291: dobro na 1ª compra de cada pacote, ou o bônus do evento (vale o maior)
      let primeira = true;
      try {
        primeira = !(await XB.p.lista(r.uid)).some((q) => q.status === 'pago' && q.pacote === pk.id);
      } catch (e) {}
      const pct = Math.max(primeira ? 100 : 0, await dmBonusPct());
      extra = Math.round((pk.d * pct) / 100);
    }
    if (oferEnt) OFS.trava.add(r.uid);
    if (!ped) {
      try {
        ped = await XB.p.insert({ id, uid: r.uid, pacote: pk.id, diamantes: pk.d + pk.bonus + extra, valor: teste ? 0 : pk.preco, metodo: teste ? 'play-teste' : 'play', status: 'aberto', criado: agora() });
      } catch (e) {
        ped = await XB.p.get(id); // dois pedidos ao mesmo tempo: o outro já criou
      }
      if (!ped) ped = await XB.p.get(id);
    }
    let deu = false;
    try {
      if (!ped || ped.uid !== r.uid) throw new Erro(409, 'Essa compra pertence a outra conta do jogo.');
      deu = await creditaPlay(ped, c.orderId || 'play');
      if (deu && oferEnt) {
        oferEnt.comprou = Date.now();
        ofSalva();
      }
    } finally {
      if (oferEnt) OFS.trava.delete(r.uid);
    }
    await gpConsome(pk.id, tok);
    return { ok: true, ja: !deu, n: deu ? n0(ped.diamantes) : 0, teste, oferta: ehOferta, diamantes: await saldo() };
  },
  async pedido(b) {
    const r = await quem(b);
    let ped = await XB.p.get(String(b.pedido || ''));
    if (!ped || ped.uid !== r.uid) throw new Erro(404, 'Pedido não encontrado.');
    if (ped.status !== 'pago' && estourou('pd:' + r.uid, 40, 60e3) === false) ped = await confereNoMP(ped);
    const r2 = await DB.get(r.uid);
    return { status: ped.status, diamantes: n0(r2 && r2.diamantes) };
  },
  async compras(b) {
    const r = await quem(b);
    const L = await XB.p.lista(r.uid);
    return { compras: L.filter((q) => q.status === 'pago').map((q) => ({ id: q.id, diamantes: q.diamantes, valor: q.valor, pago: q.pago || q.criado })) };
  },
  // v168: evento de recarga (ver o progresso / pegar o prêmio)
  async recarga(b) {
    const r0 = await quem(b),
      A = await recargaAtual();
    if (!A) return { ev: null, total: 0, pegos: [], agora: Date.now() };
    const ev = A.ev;
    if (b.acao !== 'pegar') {
      const total = await recargaTotal(r0.uid, ev);
      return { ev: rcPub(ev, A.ativo), total, pegos: arr(ev.tiers).filter((x) => rcPego(r0, ev, x.k)).map((x) => x.k), agora: Date.now() };
    }
    const T = arr(ev.tiers).find((x) => x.k === String(b.k || ''));
    if (!T) throw new Erro(400, 'Prêmio inválido.');
    if (estourou('rc:' + r0.uid, 20, 60e3)) throw new Erro(429, 'Calma, muitas tentativas seguidas.');
    return filaDm(r0.uid, async () => {
      const r = await DB.get(r0.uid);
      if (rcPego(r, ev, T.k)) return { ok: true, ja: true, itensPagos: arr(r.itens_pagos) };
      const total = await recargaTotal(r.uid, ev);
      if (total < T.n) throw new Erro(400, 'Faltam ' + (T.n - total) + ' 💎 de recarga para esse prêmio.');
      const marca = evCorta(arr(r.eventos).concat('rcp|' + ev.id + '|' + T.k), 300),
        [cat, id] = T.k.split(':');
      let patch = { eventos: marca };
      if (cat === 'm') {
        // moedas: chegam no correio
        const caixa = arr(r.caixa).concat({ id: novoId(), de: 'WorldBullet', t: Date.now(), tipo: 'moedas', n: +id, msg: '💎 Prêmio do evento de recarga ' + ev.nome }).filter(cxCabe);
        patch.caixa = caixa;
      } else if (!arr(r.itens_pagos).includes(T.k)) patch.itens_pagos = arr(r.itens_pagos).concat(T.k);
      const r2 = await DB.update(r.uid, patch);
      if (cat === 'm') avisa(r.uid, { t: 'ct' });
      console.log('🎁 recarga', r.uid, ev.id, T.k, total);
      return { ok: true, item: T.k, nome: T.nome, correio: cat === 'm', itensPagos: arr((r2 && r2.itens_pagos) || patch.itens_pagos || r.itens_pagos) };
    });
  },
  async gastar(b) {
    const r0 = await quem(b),
      k = String(b.cat || '') + ':' + String(b.id || ''),
      it = (await lojaItens())[k]; // v203: fixos + lançados pelo Criador
    if (!it) throw new Erro(400, 'Esse item não está à venda com diamantes.');
    if (SO_APP.has(k) && !b.app) throw new Erro(403, 'Esse item só pode ser comprado no app do WorldBullet (Play Store).');
    if (estourou('gs:' + r0.uid, 30, 60e3)) throw new Erro(429, 'Calma, muitas compras seguidas.');
    return filaDm(r0.uid, async () => {
      const r = await DB.get(r0.uid); // lê de novo dentro da fila
      if (arr(r.itens_pagos).includes(k)) return { ok: true, diamantes: n0(r.diamantes), ja: true };
      if (n0(r.diamantes) < it[0]) throw new Erro(400, 'Diamantes insuficientes.');
      const r2 = await DB.update(r.uid, { diamantes: n0(r.diamantes) - it[0], itens_pagos: arr(r.itens_pagos).concat(k) });
      console.log('💎 gasto', r.uid, k, it[0]);
      return { ok: true, diamantes: n0(r2 && r2.diamantes), item: k, nome: it[1] };
    });
  },
  // ---------- v328: Feirão com diamantes ----------
  async feira(b) {
    const r = await quem(b),
      ev = (await feirasNoAr()).find((e) => e.id === String(b.id || ''));
    if (!ev) throw new Erro(404, 'Este Feirão acabou.');
    return Object.assign(feEstado(ev, r), { diamantes: n0(r.diamantes) });
  },
  async feira_compra(b) {
    const r0 = await quem(b),
      i = Math.floor(+b.i);
    if (estourou('fe:' + r0.uid, 20, 60e3)) throw new Erro(429, 'Calma, muitas compras seguidas.');
    return filaDm(r0.uid, async () => {
      const r = await DB.get(r0.uid), // lê de novo dentro da fila
        ev = (await feirasNoAr()).find((e) => e.id === String(b.id || '') && e.ini <= Date.now());
      if (!ev || ev.moeda !== 'd') throw new Erro(404, 'Este Feirão acabou.');
      const E = feEstado(ev, r);
      if (!E.banca.includes(i)) throw new Erro(400, 'Esse item já saiu da banca.');
      if (n0(r.diamantes) < E.preco) throw new Erro(400, 'Diamantes insuficientes.');
      const k = String(ev.itens[i][0]),
        patch = { diamantes: n0(r.diamantes) - E.preco },
        marca = 'fe:' + ev.id + ':' + i;
      if (/^[sf]:/.test(k)) patch.itens_pagos = arr(r.itens_pagos).concat(marca + ':' + k); // selos e fichas: o jogo entrega (e confere se faltou)
      else patch.itens_pagos = arr(r.itens_pagos).concat(k.startsWith('m:') ? marca : [marca, k]);
      if (k.startsWith('m:')) patch.caixa = arr(r.caixa).concat({ id: novoId(), de: 'WorldBullet', t: Date.now(), tipo: 'moedas', n: +k.slice(2), msg: '🛒 Você levou no ' + ev.nome }).filter(cxCabe);
      const r2 = Object.assign({}, r, patch, (await DB.update(r.uid, patch)) || {});
      if (k.startsWith('m:')) avisa(r.uid, { t: 'ct' });
      console.log('🛒 feirão', r.uid, ev.id, k, E.preco);
      return Object.assign({ ok: true, item: k, diamantes: n0(r2.diamantes), itensPagos: arr(r2.itens_pagos) }, feEstado(ev, r2));
    });
  },
  // ---------- v340: Royale próprio com diamantes (i = a carta da fila; -1 = todas as da mesa) ----------
  async royale(b) {
    const r = await quem(b),
      ev = (await royalesNoAr()).find((e) => e.id === String(b.id || ''));
    if (!ev || ev.moeda !== 'd') throw new Erro(404, 'Este Royale acabou.');
    return Object.assign(rxEstado(ev, r), { diamantes: n0(r.diamantes) });
  },
  async royale_compra(b) {
    const r0 = await quem(b),
      i = Math.floor(+b.i);
    if (estourou('ry:' + r0.uid, 40, 60e3)) throw new Erro(429, 'Calma, muitas compras seguidas.');
    return filaDm(r0.uid, async () => {
      const r = await DB.get(r0.uid), // lê de novo dentro da fila
        ev = (await royalesNoAr()).find((e) => e.id === String(b.id || '') && e.ini <= Date.now());
      if (!ev || ev.moeda !== 'd') throw new Erro(404, 'Este Royale acabou.');
      const E = rxEstado(ev, r),
        L = i < 0 ? E.mesa : [i];
      if (!L.length || !L.every((x) => E.mesa.includes(x))) throw new Erro(400, 'Essa carta já saiu da mesa.');
      const preco = i < 0 ? E.todas : ev.p1;
      if (b.p !== undefined && Math.floor(+b.p) !== preco) throw new Erro(409, 'O preço mudou agora. Veja de novo antes de comprar.'); // nunca cobra diferente do que a tela mostrou
      if (n0(r.diamantes) < preco) throw new Erro(400, 'Diamantes insuficientes.');
      const C = L.map((x) => E.fila[x]),
        vivos = new Set((await royales()).map((e) => e && e.id)),
        itens = arr(r.itens_pagos).filter((k) => {
          const q = String(k).split(':');
          return q[0] !== 'ry' || (q[1] !== ev.id && vivos.has(q[1])); // Royale que nem existe mais não ocupa lugar
        });
      const patch = { diamantes: n0(r.diamantes) - preco, itens_pagos: [...new Set(itens.concat('ry:' + ev.id + ':' + E.c.concat(L).join('.'), C.filter((q) => !RX_SOLTO.includes(q[0])).map((q) => q[0] + ':' + q[1])))] };
      const r2 = Object.assign({}, r, patch, (await DB.update(r.uid, patch)) || {}),
        mo = C.reduce((t, q) => t + (q[0] === 'c' ? n0(q[1]) : 0), 0);
      if (mo) PRESENTE_MOEDAS.set(r.uid, (PRESENTE_MOEDAS.get(r.uid) || 0) + mo); // o jogo soma as moedas: não é trapaça
      console.log('🃏 royale', r.uid, ev.id, L.join('.'), preco);
      return Object.assign({ ok: true, levou: L, cartas: C, diamantes: n0(r2.diamantes), itensPagos: arr(r2.itens_pagos) }, rxEstado(ev, r2));
    });
  },
  // ---------- denunciar ----------
  async denunciar(b) {
    const r = await quem(b),
      a = await alvo(String(b.uid || '').replace(/\D/g, ''));
    if (a.uid === r.uid) throw new Erro(400, 'Não dá para denunciar você mesmo 😅');
    const motivo = String(b.motivo || '');
    if (!MOTIVOS[motivo]) throw new Erro(400, 'Escolha um motivo.');
    if (estourou('dn:' + r.uid + ':' + a.uid, 1, 864e5)) throw new Erro(429, 'Você já denunciou esse jogador hoje. O Criador vai olhar.');
    if (estourou('dn:' + r.uid, 10, 3600e3)) throw new Erro(429, 'Muitas denúncias seguidas. Espere um pouco.');
    await XB.d.insert({ alvo: a.uid, autor: r.uid, motivo, detalhe: limpaTxt(b.detalhe, 200), mid: limpaTxt(b.mid, 20) || null, status: 'aberta' });
    return { ok: true, msg: 'Denúncia enviada. Obrigado por ajudar! 🚩' };
  },
  // ---------- e-mail e recuperar senha ----------
  async email(b) {
    const r = await quem(b);
    // v254: 400 (e não 401): senha errada aqui não pode deslogar a pessoa
    if (!(await confereSenha(String(b.senha || '').slice(0, 64), r.senha))) throw new Erro(400, 'Senha errada.');
    const e = String(b.email || '').trim().toLowerCase();
    if (e && !okEmail(e)) throw new Erro(400, 'E-mail inválido.');
    if (!e) {
      await DB.update(r.uid, { email: null, eventos: arr(r.eventos).filter((x) => x !== 'email_ok') });
      return { ok: true, email: null };
    }
    // v254: sem o e-mail ligado no Render, salva direto (do jeito antigo)
    if (!MAIL_OK) {
      await DB.update(r.uid, { email: e });
      return { ok: true, email: mascara(e), semCodigo: true };
    }
    // v254: com e-mail ligado, manda um código pra confirmar que o e-mail é da pessoa
    if (estourou('emc:' + r.uid, 4, 3600e3)) throw new Erro(429, 'Você já pediu muitos códigos. Tente daqui a uma hora.');
    const cod = String(crypto.randomInt(100000, 1000000));
    await DB.update(r.uid, { reset: { tipo: 'email', e, h: hashCodigo(r.uid, 'em' + cod), exp: Date.now() + 15 * 60e3, n: 0 } });
    try {
      await mandaEmail(
        e,
        'WorldBullet · confirme seu e-mail',
        '<div style="font-family:Arial,sans-serif;font-size:16px"><h2 style="color:#e0a800">WorldBullet</h2><p>Olá, <b>' +
          String(r.nome).replace(/[<>&]/g, '') +
          '</b>! Seu código para confirmar o e-mail da conta é:</p><p style="font-size:32px;font-weight:bold;letter-spacing:6px">' +
          cod +
          '</p><p>Ele vale por 15 minutos. Se não foi você que pediu, é só ignorar este e-mail.</p></div>',
      );
    } catch (x) {
      console.warn('e-mail não foi:', x.message);
      throw new Erro(503, 'Não deu para mandar o e-mail agora. Confira se ele está certo ou tente mais tarde.');
    }
    return { ok: true, precisa: true, para: mascara(e) };
  },
  // v254: notificações no celular
  async push_chave() {
    if (!VAPID) throw new Erro(503, 'Notificações desligadas no servidor.');
    return { ok: true, chave: VAPID.pub };
  },
  async push_salva(b) {
    const r = await quem(b),
      sb = b.sub || {};
    const ep = String(sb.endpoint || ''),
      k = sb.keys || {};
    if (!/^https:\/\/[^\s]{10,600}$/.test(ep) || !/^[A-Za-z0-9_-]{40,140}$/.test(String(k.p256dh || '')) || !/^[A-Za-z0-9_-]{10,40}$/.test(String(k.auth || '')))
      throw new Erro(400, 'Inscrição inválida.');
    try {
      await DB.update(r.uid, { push: { endpoint: ep, keys: { p256dh: String(k.p256dh), auth: String(k.auth) }, t: Date.now() } });
    } catch (e) {
      throw new Erro(503, 'O banco ainda não tem a coluna das notificações (o Criador precisa rodar o atualizacao_v254.sql).');
    }
    return { ok: true };
  },
  async push_tira(b) {
    const r = await quem(b);
    await DB.update(r.uid, { push: null }).catch(() => {});
    return { ok: true };
  },
  // v254: confirma o código que chegou no e-mail
  async email_confirma(b) {
    const r = await quem(b),
      R = r.reset;
    if (!R || R.tipo !== 'email' || !R.h) throw new Erro(400, 'Peça um código primeiro.');
    if (R.exp < Date.now() || R.n >= 5) {
      await DB.update(r.uid, { reset: null });
      throw new Erro(400, 'Esse código venceu. Peça outro.');
    }
    const cod = String(b.codigo || '').replace(/\D/g, '');
    const a = Buffer.from(hashCodigo(r.uid, 'em' + cod)),
      c = Buffer.from(R.h);
    if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) {
      await DB.update(r.uid, { reset: Object.assign({}, R, { n: (R.n | 0) + 1 }) });
      throw new Erro(400, 'Código errado.');
    }
    const ev = arr(r.eventos),
      premio = !ev.includes('email_premio');
    const ev2 = ev.filter((x) => x !== 'email_ok' && x !== 'email_premio').concat(['email_ok', 'email_premio']);
    await DB.update(r.uid, { email: R.e, reset: null, eventos: ev2 });
    return { ok: true, email: mascara(R.e), premio };
  },
  async esqueci(b, ip) {
    if (!MAIL_OK) throw new Erro(503, 'A recuperação por e-mail ainda não foi ligada. Fale com o Criador do jogo.');
    if (estourou('esq:' + ip, 6, 3600e3)) throw new Erro(429, 'Muitos pedidos. Tente daqui a uma hora.');
    const usuario = String(b.usuario || '').toLowerCase().trim();
    const msg = 'Se essa conta tiver e-mail, mandamos um código de 6 números pra ele. Olhe também o spam. Vale por 15 minutos.';
    const r = okUser(usuario) ? await DB.byUser(usuario) : null;
    if (!r || !r.email || r.banido) return { ok: true, msg };
    if (estourou('esqU:' + r.uid, 3, 3600e3)) return { ok: true, msg };
    const cod = String(crypto.randomInt(100000, 1000000));
    await DB.update(r.uid, { reset: { h: hashCodigo(r.uid, cod), exp: Date.now() + 15 * 60e3, n: 0 } });
    try {
      await mandaEmail(
        r.email,
        'WorldBullet · código para trocar a senha',
        '<div style="font-family:Arial,sans-serif;font-size:16px"><h2 style="color:#e0a800">WorldBullet</h2><p>Olá, <b>' +
          String(r.nome).replace(/[<>&]/g, '') +
          '</b>! Seu código para criar uma senha nova é:</p><p style="font-size:32px;font-weight:bold;letter-spacing:6px">' +
          cod +
          '</p><p>Ele vale por 15 minutos. Se não foi você que pediu, é só ignorar este e-mail.</p></div>',
      );
    } catch (e) {
      console.warn('e-mail não foi:', e.message);
      throw new Erro(503, 'Não deu para mandar o e-mail agora. Tente de novo mais tarde.');
    }
    return { ok: true, msg };
  },
  async redefinir(b, ip) {
    if (estourou('red:' + ip, 20, 3600e3)) throw new Erro(429, 'Muitas tentativas. Tente mais tarde.');
    const usuario = String(b.usuario || '').toLowerCase().trim(),
      cod = String(b.codigo || '').replace(/\D/g, ''),
      nova = String(b.nova || '');
    if (nova.length < 6 || nova.length > 64) throw new Erro(400, 'A senha nova precisa ter de 6 a 64 caracteres.');
    const r = okUser(usuario) ? await DB.byUser(usuario) : null,
      R = r && r.reset;
    if (!R || !R.h || R.tipo === 'email') throw new Erro(400, 'Peça um código primeiro.');
    if (R.exp < Date.now() || R.n >= 5) {
      await DB.update(r.uid, { reset: null });
      throw new Erro(400, 'Esse código venceu. Peça outro.');
    }
    const a = Buffer.from(hashCodigo(r.uid, cod)),
      c = Buffer.from(R.h);
    if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) {
      await DB.update(r.uid, { reset: Object.assign({}, R, { n: (R.n | 0) + 1 }) });
      throw new Erro(401, 'Código errado.');
    }
    const r2 = await DB.update(r.uid, { senha: await hashSenha(nova), reset: null, visto: agora() });
    RL.delete('falha:' + usuario);
    return { token: fazToken(r.uid, await sessNova(r.uid)), conta: await minha(r2 || r, true) };
  },
  // ---------- eventos ----------
  async eventos(b) {
    const A = await eventosAtivos();
    let meus = [];
    const uid = leToken(b.token);
    if (uid) {
      const r = await contaDoToken(uid).catch(() => null);
      if (r) meus = arr(r.eventos);
    }
    const RA = await recargaAtual().catch(() => null);
    // v327: a lista das skins só vai quando mudou (o jogo manda a versão que já tem)
    const sk = SKC.v || (await skinsCfg()) ? await skinsPub().catch(() => null) : null,
      fe = await feirasNoAr().catch(() => null),
      rx = await royalesNoAr().catch(() => null), // v340
      skv = sk && SKC.v && fe && FEI.v && rx && RXC.v ? crypto.createHash('md5').update(JSON.stringify([sk, fe, rx])).digest('hex').slice(0, 10) : undefined;
    return { eventos: A.map(evPub), pegos: meus, agora: Date.now(), recarga: RA ? rcPub(RA.ev, RA.ativo) : null, skv, skins: skv && skv !== b.skv ? sk : undefined, feiras: skv && skv !== b.skv ? fe : undefined, royales: skv && skv !== b.skv ? rx : undefined }; // v168
  },
  async evento_resgatar(b) {
    const r = await quem(b),
      e = (await eventosAtivos()).find((x) => x.id === b.id && x.tipo === 'presente');
    if (!e) throw new Erro(404, 'Esse evento acabou.');
    if (arr(r.eventos).includes(e.id)) return { ok: true, ja: true };
    await DB.update(r.uid, { eventos: evCorta(arr(r.eventos).concat(e.id), 100) });
    const item = e.item ? { tipo: 'item', cat: e.item.cat, item: e.item.id, nome: e.item.nome } : { tipo: 'moedas', n: e.n | 0 };
    await daPresente(await DB.get(r.uid), Object.assign(item, { msg: 'Presente do evento ' + e.nome + ' 🎉' }), 'Evento');
    return { ok: true };
  },
  // ---------- guildas ----------
  async guilda(b) {
    const r = await quem(b),
      ac = String(b.acao || '');
    if (estourou('gd:' + r.uid, 60, 60e3)) throw new Erro(429, 'Calma, muitas ações seguidas.');
    await guildasCache();
    const minhaG = async () => {
      const g = r.guilda ? await XB.g.get(r.guilda) : null;
      return g && cargoDe(g, r.uid) ? g : null;
    };
    const lista = async () => {
      await carregaRank();
      return GC.list.map((g) => ({ id: g.id, nome: g.nome, tag: g.tag, emblema: g.emblema, descr: g.descr || '', aberta: !!g.aberta, n: arr(g.membros).length, pontos: gPontos(g) }));
    };
    if (ac === 'minha') {
      const g = await minhaG();
      return { guilda: g ? await gDetalhe(g, r.uid) : null };
    }
    if (ac === 'ver') {
      const g = await XB.g.get(String(b.id || ''));
      if (!g) throw new Erro(404, 'Guilda não encontrada.');
      return { guilda: await gDetalhe(g, r.uid) };
    }
    if (ac === 'buscar') {
      const q = chaveG(limpaTxt(b.q, 16));
      const L = (await lista()).filter((g) => !q || chaveG(g.nome).includes(q) || g.tag.toLowerCase() === q);
      return { guildas: L.sort((a, c) => c.pontos - a.pontos || c.n - a.n).slice(0, 30) };
    }
    if (ac === 'ranking') return { guildas: (await lista()).sort((a, c) => c.pontos - a.pontos || c.n - a.n).slice(0, 50) };
    if (ac === 'criar') {
      if (await minhaG()) throw new Erro(400, 'Você já está numa guilda. Saia dela primeiro.');
      const nome = limpaTxt(b.nome, 16).replace(/\s+/g, ' '),
        tag = String(b.tag || '')
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '');
      if (nome.length < 3) throw new Erro(400, 'O nome da guilda precisa de 3 a 16 letras.');
      if (tag.length < 2 || tag.length > 4) throw new Erro(400, 'A sigla precisa de 2 a 4 letras ou números.');
      const g = {
        id: 'g' + crypto.randomBytes(4).toString('hex'),
        nome,
        chave: chaveG(nome),
        tag,
        emblema: EMBLEMAS.includes(b.emblema) ? b.emblema : EMBLEMAS[0],
        descr: limpaTxt(b.descr, 80),
        dono: r.uid,
        membros: [{ u: r.uid, c: 'lider', t: Date.now() }],
        pedidos: [],
        chat: [{ s: 1, m: r.nome + ' criou a guilda 🎉', t: Date.now() }],
        aberta: b.aberta !== false,
        criado: agora(),
      };
      if (await XB.g.byChave(g.chave)) throw new Erro(409, 'Já existe uma guilda com esse nome.');
      const ok = await XB.g.insert(g);
      if (!ok) throw new Erro(409, 'Já existe uma guilda com esse nome.');
      await DB.update(r.uid, { guilda: g.id });
      GC.t = 0;
      return { guilda: await gDetalhe(g, r.uid) };
    }
    if (ac === 'entrar') {
      if (await minhaG()) throw new Erro(400, 'Você já está numa guilda.');
      const g = await XB.g.get(String(b.id || ''));
      if (!g) throw new Erro(404, 'Guilda não encontrada.');
      if (arr(g.membros).length >= GMAX) throw new Erro(400, 'Essa guilda está cheia (' + GMAX + ' membros).');
      if (!g.aberta) {
        if (!arr(g.pedidos).includes(r.uid)) await XB.g.update(g.id, { pedidos: com(g.pedidos, r.uid, 50) });
        gAvisa(g, { t: 'ct', gped: { nome: r.nome } }, ['lider', 'vice']);
        return { msg: 'Pedido enviado! O líder da ' + g.nome + ' precisa aceitar.' };
      }
      const ng = await XB.g.update(g.id, {
        membros: arr(g.membros).concat({ u: r.uid, c: 'membro', t: Date.now() }),
        pedidos: sem(g.pedidos, r.uid),
        chat: arr(g.chat).concat({ s: 1, m: r.nome + ' entrou na guilda 👋', t: Date.now() }).slice(-40),
      });
      await DB.update(r.uid, { guilda: g.id });
      GC.t = 0;
      gAvisa(ng, { t: 'gch' });
      return { msg: 'Bem-vindo à ' + g.nome + '!', guilda: await gDetalhe(ng, r.uid) };
    }
    // daqui pra baixo: só quem está numa guilda
    const g = await minhaG();
    if (!g) throw new Erro(400, 'Você não está numa guilda.');
    const eu = cargoDe(g, r.uid),
      chefe = eu === 'lider' || eu === 'vice';
    if (ac === 'sair') {
      await gTira(g, r.uid, r.nome + ' saiu da guilda');
      return { msg: 'Você saiu da ' + g.nome + '.', guilda: null };
    }
    if (ac === 'chat') {
      const m = limpaTxt(b.m, 140);
      if (!m) throw new Erro(400, 'Escreva a mensagem.');
      if (estourou('gc:' + r.uid, 20, 60e3)) throw new Erro(429, 'Calma, muitas mensagens seguidas.');
      const msg = { u: r.uid, n: r.nome, vf: r.vf | 0, m, t: Date.now() };
      await XB.g.update(g.id, { chat: arr(g.chat).concat(msg).slice(-40) });
      gAvisa(g, { t: 'gch', g: g.id, msg });
      return { ok: true };
    }
    if (ac === 'aceitar' || ac === 'recusar') {
      if (!chefe) throw new Erro(403, 'Só o líder ou o vice podem fazer isso.');
      const uid = String(b.uid || '');
      if (!arr(g.pedidos).includes(uid)) throw new Erro(400, 'Esse pedido não existe mais.');
      if (ac === 'recusar') {
        await XB.g.update(g.id, { pedidos: sem(g.pedidos, uid) });
        return { guilda: await gDetalhe(await XB.g.get(g.id), r.uid) };
      }
      const a = await DB.get(uid);
      if (!a) throw new Erro(404, 'Esse jogador não existe mais.');
      if (a.guilda && a.guilda !== g.id) {
        await XB.g.update(g.id, { pedidos: sem(g.pedidos, uid) });
        throw new Erro(400, a.nome + ' já entrou em outra guilda.');
      }
      if (arr(g.membros).length >= GMAX) throw new Erro(400, 'A guilda está cheia.');
      const ng = await XB.g.update(g.id, {
        membros: arr(g.membros).concat({ u: uid, c: 'membro', t: Date.now() }),
        pedidos: sem(g.pedidos, uid),
        chat: arr(g.chat).concat({ s: 1, m: a.nome + ' entrou na guilda 👋', t: Date.now() }).slice(-40),
      });
      await DB.update(uid, { guilda: g.id });
      avisa(uid, { t: 'ct', gok: { nome: g.nome } });
      gAvisa(ng, { t: 'gch' });
      GC.t = 0;
      return { guilda: await gDetalhe(ng, r.uid) };
    }
    if (ac === 'expulsar') {
      const uid = String(b.uid || ''),
        c = cargoDe(g, uid);
      if (!c || uid === r.uid) throw new Erro(400, 'Esse jogador não está na guilda.');
      if (!(eu === 'lider' || (eu === 'vice' && c === 'membro'))) throw new Erro(403, 'Você não pode expulsar esse jogador.');
      const a = await DB.get(uid);
      await gTira(g, uid, (a ? a.nome : 'Alguém') + ' foi removido da guilda');
      avisa(uid, { t: 'ct', gfora: { nome: g.nome } });
      return { guilda: await gDetalhe(await XB.g.get(g.id), r.uid) };
    }
    if (ac === 'cargo') {
      if (eu !== 'lider') throw new Erro(403, 'Só o líder pode mudar cargos.');
      const uid = String(b.uid || ''),
        c = String(b.c || '');
      if (!cargoDe(g, uid) || uid === r.uid || !['vice', 'membro', 'lider'].includes(c)) throw new Erro(400, 'Cargo inválido.');
      const M = arr(g.membros).map((m) => Object.assign({}, m));
      for (const m of M) if (m.u === uid) m.c = c;
      if (c === 'lider') for (const m of M) if (m.u === r.uid) m.c = 'vice'; // passou a liderança
      const ng = await XB.g.update(g.id, { membros: M });
      gAvisa(ng, { t: 'gch' });
      return { guilda: await gDetalhe(ng, r.uid) };
    }
    if (ac === 'editar') {
      if (!chefe) throw new Erro(403, 'Só o líder ou o vice podem editar.');
      const p = {};
      if (b.descr !== undefined) p.descr = limpaTxt(b.descr, 80);
      if (b.aberta !== undefined) p.aberta = !!b.aberta;
      if (EMBLEMAS.includes(b.emblema)) p.emblema = b.emblema;
      const ng = await XB.g.update(g.id, p);
      GC.t = 0;
      return { guilda: await gDetalhe(ng, r.uid) };
    }
    throw new Erro(400, 'Ação desconhecida.');
  },
  // excluir a conta de vez (pede a senha). Também sai da lista de amigos de todo mundo.
  async excluir(b, ip) {
    const r = await quem(b);
    if (estourou('ex:' + ip, 10, 3600e3)) throw new Erro(429, 'Muitas tentativas. Tente mais tarde.');
    const viaGoogle = b.cred ? await ggDono(b.cred, r.uid).catch(() => false) : false; // v286
    if (!viaGoogle && !(await confereSenha(String(b.senha || '').slice(0, 64), r.senha))) throw new Erro(401, b.cred ? 'Essa conta Google não é a desta conta.' : 'Senha errada.');
    if (r.admin) throw new Erro(400, 'A conta do Criador não pode ser excluída pelo jogo (tire o ADMIN no Render antes).');
    const outros = new Set(arr(r.amigos).concat(arr(r.pedidos), arr(r.enviados)));
    for (const f of outros) {
      const a = await DB.get(f).catch(() => null);
      if (a) await DB.update(f, { amigos: sem(a.amigos, r.uid), pedidos: sem(a.pedidos, r.uid), enviados: sem(a.enviados, r.uid) });
    }
    if (r.guilda) {
      const g = await XB.g.get(r.guilda).catch(() => null);
      if (g) await gTira(g, r.uid, r.nome + ' saiu da guilda').catch(() => {});
    }
    await DB.remove(r.uid);
    try {
      const M = await ggMapa(); // v286: tira o Google ligado a ela
      let mudou = false;
      for (const [k, v] of [...M]) if (v.u === r.uid) M.delete(k), (mudou = true);
      if (mudou) await ggSalva();
    } catch (e) {}
    await lapide(r.uid, r.nome, 'jogador'); // v158: pesquisando o ID aparece "Conta excluída pelo jogador"
    const S = porConta.get(r.uid);
    if (S) for (const c of S) (c.uid = null), (c.vf = 0);
    porConta.delete(r.uid);
    RANK.t = 0;
    console.log('conta excluída', r.uid);
    return { ok: true };
  },
  async admin(b, ip, req) {
    const r = await quem(b);
    if (!r.admin) throw new Erro(403, 'Só o Criador pode usar isso.');
    if (b.acao === 'suspeitos') {
      // v263: quem o anti-trapaça pegou nas partidas online
      if (!AC.susp.length) AC.susp = arr(await XB.c.get('suspeitos').catch(() => null));
      if (b.limpar) {
        AC.susp = [];
        await XB.c.set('suspeitos', []).catch(() => {});
      }
      return { lista: AC.susp.slice(0, 100) };
    }
    if (b.acao === 'erros') {
      // v319: saúde do jogo
      const M = await errMapa();
      if (b.apagar) M.l.delete(String(b.apagar));
      if (b.limpar) M.l.clear();
      if (b.apagar || b.limpar) errSalva();
      return {
        dias: Object.entries(M.d).sort((x, y) => (x[0] < y[0] ? 1 : -1)).slice(0, 7).map(([dia, d]) => Object.assign({ dia }, d)),
        lista: [...M.l].map(([k, x]) => Object.assign({ k }, x)).sort((x, y) => y.n - x.n || y.t2 - x.t2).slice(0, 60),
      };
    }
    if (b.acao === 'metricas') {
      // v301: números do jogo
      const dias = await mtrResumo(14);
      let cv = 0,
        cvp = 0;
      for (const c of (await convMapa()).values()) {
        cv++;
        if (c.pago) cvp++;
      }
      return { dias, convites: cv, convitesPagos: cvp };
    }
    if (b.acao === 'testelinks') {
      // v293: link do Grupo do Google dos testadores
      if (b.grupo != null) {
        const g = String(b.grupo).trim();
        if (g && !/^https:\/\/groups\.google\.com\/[\w\-./?=&#%]+$/.test(g)) throw new Erro(400, 'O link precisa começar com https://groups.google.com/');
        await XB.c.set('testelinks', { grupo: g });
      }
      return await API.testeLinks();
    }
    if (b.acao === 'feedback') {
      // v285: feedback e bugs dos jogadores
      const L = await fbCarrega();
      if (b.apagar) FB.lista = L.filter((x) => x.id !== b.apagar);
      if (b.limpar) FB.lista = [];
      if (b.apagar || b.limpar) fbSalva();
      return { lista: (FB.lista || []).slice(0, 150), total: (FB.lista || []).length };
    }
    if (b.acao === 'denuncias') {
      const L = await XB.d.list('aberta'),
        P = await DB.many([...new Set(L.flatMap((d) => [d.alvo, d.autor]))]),
        by = {};
      for (const p of P) by[p.uid] = p;
      return {
        denuncias: L.map((d) => ({ id: d.id, alvo: { uid: d.alvo, nome: (by[d.alvo] || {}).nome || '(conta excluída)' }, autor: { uid: d.autor, nome: (by[d.autor] || {}).nome || '?' }, motivo: MOTIVOS[d.motivo] || d.motivo, detalhe: d.detalhe || '', criado: d.criado })),
      };
    }
    if (b.acao === 'denuncia') {
      await XB.d.update(b.id, { status: b.st === 'ignorada' ? 'ignorada' : 'resolvida' });
      return { ok: true };
    }
    if (b.acao === 'vendas') {
      const L = await XB.p.lista(null),
        P = await DB.many([...new Set(L.map((q) => q.uid))]),
        by = {};
      for (const p of P) by[p.uid] = p.nome;
      const tot = L.reduce((t, q) => t + +q.valor, 0);
      return { vendas: L.map((q) => ({ id: q.id, nome: by[q.uid] || '?', uid: q.uid, diamantes: q.diamantes, valor: q.valor, pago: q.pago || q.criado, metodo: q.metodo })), total: Math.round(tot * 100) / 100, loja: MP_OK, play: GP_OK, playErro: GP_ERRO };
    }
    if (b.acao === 'eventos') return { eventos: (await eventosAtivos(true)).map(evPub), tipos: ['moedas2x', 'xp2x', 'pontos2x', 'estrelas2x', 'presente', 'dmbonus'] };
    if (b.acao === 'evento_criar') {
      const tipo = String(b.tipo || '');
      if (!['moedas2x', 'xp2x', 'pontos2x', 'estrelas2x', 'presente', 'dmbonus'].includes(tipo)) throw new Erro(400, 'Tipo de evento inválido.');
      const pct = Math.max(10, Math.min(300, Math.round(+b.pct || 0))); // v291: bônus de diamantes na loja do app
      const h = Math.max(1, Math.min(720, +b.horas || 0)),
        nome = limpaTxt(b.nome, 40) || (tipo === 'moedas2x' ? 'Moedas em dobro' : tipo === 'xp2x' ? 'XP em dobro' : tipo === 'pontos2x' ? 'Pontos de ranque em dobro' : tipo === 'estrelas2x' ? 'Estrelas do 4v4 em dobro' : tipo === 'dmbonus' ? 'Bônus de diamantes +' + pct + '%' : 'Presente');
      const e = { id: novoId(), tipo, nome, ini: Date.now(), fim: Date.now() + h * 3600e3 };
      if (tipo === 'dmbonus') e.pct = pct;
      if (tipo === 'presente') {
        if (b.cat && ['g', 'p', 'ch', 'e', 'a', 'b', 'w', 'r'].includes(b.cat) && b.id) e.item = { cat: b.cat, id: limpaTxt(b.id, 40), nome: limpaTxt(b.nomeItem, 40) || 'Item' };
        else e.n = Math.max(1, Math.min(1e5, Math.floor(+b.n || 0)));
      }
      await eventosAtivos(true);
      const L = EV.list.filter((x) => x && x.fim > Date.now()).concat(e);
      await XB.c.set('eventos', L);
      EV.t = 0;
      for (const S of porConta.values()) for (const c of S) send(c, { t: 'ev' }); // todo mundo online vê na hora
      return { ok: true, eventos: (await eventosAtivos(true)).map(evPub) };
    }
    if (b.acao === 'evento_fim') {
      await eventosAtivos(true);
      const L = EV.list.map((x) => (x && x.id === b.id ? Object.assign({}, x, { fim: Date.now() - 1 }) : x)).filter((x) => x && x.fim > Date.now() - 864e5);
      await XB.c.set('eventos', L);
      EV.t = 0;
      for (const S of porConta.values()) for (const c of S) send(c, { t: 'ev' });
      return { ok: true, eventos: (await eventosAtivos(true)).map(evPub) };
    }
    // v168: eventos de recarga (criar, editar, apagar e ver quantos pegaram cada prêmio)
    if (b.acao === 'recargas' || b.acao === 'recarga_salvar' || b.acao === 'recarga_apagar') {
      let L = (await recargas(true)).slice();
      if (b.acao === 'recarga_salvar') {
        const e = rcValida(b.ev || {});
        const i = L.findIndex((x) => x.id === e.id);
        if (i >= 0) L[i] = e;
        else L.push(e);
        L = L.filter((x) => x.fim + RC_RESGATE + 60 * 864e5 > Date.now()).slice(-30); // os bem velhos saem
        await XB.c.set('recargas', L);
        const sk = arr(e.tiers).map((x) => skDe(x.k)).filter(Boolean); // v327
        if (sk.length) {
          const c = await skinsCfg(true);
          await skinsSalva({ on: c.on, ja: [...new Set(c.ja.concat(sk))] });
        }
      } else if (b.acao === 'recarga_apagar') {
        L = L.filter((x) => x.id !== String(b.id || ''));
        await XB.c.set('recargas', L);
      }
      RCG.t = 0;
      if (b.acao !== 'recargas') for (const S of porConta.values()) for (const c of S) send(c, { t: 'ev' }); // aparece na hora pra quem tá online
      // quantos pegaram cada prêmio
      let rows = [];
      try {
        rows = await DB.resumo();
      } catch (e) {}
      const cont = {};
      for (const x of rows) for (const s of arr(x.eventos)) if (typeof s === 'string' && s.startsWith('rcp|')) cont[s] = (cont[s] || 0) + 1;
      return { recargas: (await recargas(true)).map((e) => Object.assign(rcPub(e, e.ini <= Date.now() && Date.now() <= e.fim), { pegos: arr(e.tiers).map((x) => cont['rcp|' + e.id + '|' + x.k] || 0) })), agora: Date.now() };
    }
    // v327: skins de arma — onde cada uma entra
    if (b.acao === 'skin_por') {
      const ids = [...new Set(arr(b.ids).map(String))].filter((x) => SKIN_ID.test(x)).slice(0, 100),
        onde = String(b.onde || ''),
        nomes = obj(b.nomes),
        nome = (id) => limpaTxt(nomes[id], 40) || id,
        n = Math.floor(+b.n);
      if (!ids.length) throw new Erro(400, 'Escolha pelo menos 1 skin.');
      if (!['guardar', 'royale', 'moedas', 'dm', 'evento', 'presente', 'feira'].includes(onde)) throw new Erro(400, 'Lugar inválido.');
      if (onde === 'moedas' && !(n >= 50 && n <= 100000)) throw new Erro(400, 'Preço inválido (50 a 100.000 moedas).');
      if (onde === 'dm' && !(n >= 1 && n <= 99999)) throw new Erro(400, 'Preço inválido (1 a 99.999 diamantes).');
      if (onde === 'evento' && !(n >= 1 && n <= 5000)) throw new Erro(400, 'Quantidade inválida (1 a 5.000).');
      const FL = (await feiras(true)).filter((e) => e && e.fim > Date.now()),
        presa = FL.find((e) => arr(e.itens).some((q) => ids.includes(String(q[0]).slice(2))));
      if (presa) throw new Erro(400, 'Tem skin aí que está no ' + presa.nome + '. Encerre ele antes.');
      // v340: Royales próprios
      const RL = (await royales(true)).filter((e) => e && e.fim > Date.now() - 30 * 864e5),
        noAr = RL.filter((e) => e.fim > Date.now()),
        alvoR = onde === 'royale' && String(b.det || '').startsWith('x:') ? noAr.find((e) => 'x:' + e.id === b.det) : null,
        presaR = noAr.find((e) => e !== alvoR && arr(e.itens).some((q) => ids.includes(String(q[0]).slice(2))));
      if (presaR) throw new Erro(400, 'Tem item aí que está no ' + presaR.nome + '. Tire de lá ou encerre ele antes.');
      if (String(b.det || '').startsWith('x:') && !alvoR) throw new Erro(404, 'Este Royale já acabou.');
      if (alvoR) {
        if (alvoR.moeda === 'd') throw new Erro(400, 'Num Royale de diamantes não dá pra pôr prêmio depois que abriu: tem gente com a fila montada.');
        const tem = new Set(alvoR.itens.map((q) => q[0])),
          mais = ids.filter((id) => !tem.has(skKey(id)));
        if (alvoR.itens.length + mais.length > 12) throw new Erro(400, 'Cabem até 12 prêmios em cada Royale.');
        alvoR.itens = alvoR.itens.concat(mais.map((id) => [skKey(id), nome(id), ['l', 'e', 'r'].includes(obj(b.rars)[id]) ? b.rars[id] : 'r']));
      }
      if (onde === 'feira') {
        if (ids.length > 10) throw new Erro(400, 'Escolha até 10 skins.');
        if (!(n >= 1 && n <= (b.moeda === 'd' ? 5000 : 50000))) throw new Erro(400, 'Preço inválido.');
        if (FL.length >= 5) throw new Erro(400, 'Já tem 5 Feirões no ar. Encerre um antes.');
      }
      const c = await skinsCfg(true),
        v = { on: Object.assign({}, c.on), ja: [...new Set(c.ja.concat(onde === 'guardar' || onde === 'dm' || (onde === 'feira' && b.moeda === 'd') ? [] : ids))] }, // o que só sai pago não vira livre: vale quem tem a compra guardada
        X = Object.assign({}, await lojaExtra(true));
      let mexeuX = false;
      for (const id of ids) {
        delete v.on[id]; // cada skin entra num lugar por vez
        if (X[skKey(id)]) delete X[skKey(id)], (mexeuX = true);
        if (alvoR) continue; // v340: quem diz onde está é a lista de Royales
        if (onde === 'royale') v.on[id] = { o: 'royale', d: ['armas', 'ouro', 'gelo', 'anonovo'].includes(b.det) ? b.det : 'armas', ini: Date.now() };
        else if (onde === 'moedas') v.on[id] = { o: 'moedas', n, ini: Date.now() };
        else if (onde === 'dm') X[skKey(id)] = [n, nome(id), Date.now()], (mexeuX = true);
        else if (onde === 'evento') v.on[id] = { o: 'evento', d: ['k', 'm', 'w'].includes(b.det) ? b.det : 'k', n, ini: Date.now(), ate: Date.now() + Math.max(1, Math.min(60, +b.dias || 7)) * 864e5, nome: limpaTxt(b.nome, 40) };
      }
      if (onde === 'feira') {
        const dias = Math.max(1, Math.min(60, +b.dias || 7)),
          ev = { id: novoId().replace(/[^\w-]/g, ''), nome: limpaTxt(b.nome, 28) || 'Feirão', ini: Date.now(), fim: Date.now() + dias * 864e5, moeda: b.moeda === 'd' ? 'd' : 'c', p0: n, cor: FE_COR[FL.length % FE_COR.length], itens: ids.map((id) => [skKey(id), nome(id)]).concat(FE_EXTRA.slice(0, 10 - ids.length).map((k) => [k])) };
        await XB.c.set('feiras', FL.concat(ev));
        FEI.v = FL.concat(ev);
        FEI.t = Date.now();
      }
      if (alvoR) await royalesSalva(RL);
      await skinsSalva(v);
      if (mexeuX) {
        await XB.c.set('loja_extra', X);
        LJX.v = X;
        LJX.t = Date.now();
      }
      if (onde === 'presente') {
        const h = Math.max(1, Math.min(720, +b.horas || 24));
        await eventosAtivos(true);
        const L = EV.list.filter((x) => x && x.fim > Date.now()).concat(ids.slice(0, 10).map((id) => ({ id: novoId(), tipo: 'presente', nome: nome(id), ini: Date.now(), fim: Date.now() + h * 3600e3, item: { cat: skCat(id), id, nome: nome(id) } })));
        await XB.c.set('eventos', L);
        EV.t = 0;
      }
      for (const S of porConta.values()) for (const k of S) send(k, { t: 'ev' }); // todo mundo online vê na hora
      return { ok: true, skins: await skinsPub(), feiras: await feirasNoAr(), royales: await royalesNoAr() };
    }
    if (b.acao === 'feira_tirar') {
      const FL = await feiras(true),
        ev = FL.find((e) => e && e.id === String(b.id || ''));
      if (!ev) throw new Erro(404, 'Feirão não encontrado.');
      const L = FL.filter((e) => e && e.id !== ev.id && e.fim > Date.now() - 30 * 864e5);
      await XB.c.set('feiras', L);
      FEI.v = L;
      FEI.t = Date.now();
      for (const S of porConta.values()) for (const k of S) send(k, { t: 'ev' });
      return { ok: true, skins: await skinsPub(), feiras: await feirasNoAr(), royales: await royalesNoAr() };
    }
    // v340: ROYALE PRÓPRIO — criar, editar e encerrar
    if (b.acao === 'royale_por') {
      const RL = (await royales(true)).filter((e) => e && e.fim > Date.now() - 30 * 864e5),
        noAr = RL.filter((e) => e.fim > Date.now()),
        era = b.id ? noAr.find((e) => e.id === String(b.id)) : null;
      if (b.id && !era) throw new Erro(404, 'Este Royale já acabou. Crie outro.');
      if (!era && noAr.length >= 12) throw new Erro(400, 'Já tem 12 Royales no ar. Encerre um antes.');
      const trava = !!era && era.moeda === 'd', // tem gente com a fila montada: prêmios, garantia e moeda ficam como estão
        moeda = trava ? 'd' : era ? 'c' : b.moeda === 'd' ? 'd' : 'c',
        p1 = Math.floor(+b.p1),
        gar = trava ? era.gar : Math.floor(+b.gar),
        vi = new Set(),
        itens = trava
          ? era.itens
          : arr(b.itens)
              .map((q) => [String(arr(q)[0] || ''), limpaTxt(arr(q)[1], 40), ['l', 'e', 'r'].includes(arr(q)[2]) ? arr(q)[2] : 'r'])
              .filter((q) => !vi.has(q[0]) && vi.add(q[0]))
              .slice(0, 12);
      if (!itens.length) throw new Erro(400, 'Escolha o prêmio principal.');
      for (const [k] of itens) {
        const [cat, id] = k.split(':');
        if (cat === 'ch' || !LOJA_CATS.includes(cat) || !/^[a-z0-9_]{1,40}$/.test(id || '') || id === 'none') throw new Erro(400, 'Tem prêmio inválido na lista.');
        if (EXCLUSIVOS[id] || LD_ID.test(id) || SKIN_NV[id]) throw new Erro(400, 'Esse prêmio é só de quem conquista no jogo: ' + (itens.find((q) => q[0] === k)[1] || id));
      }
      if (!(p1 >= 1 && p1 <= (moeda === 'd' ? 2000 : 20000))) throw new Erro(400, 'Preço da carta inválido.');
      if (!(gar >= 8 && gar <= 60)) throw new Erro(400, 'O principal tem que sair em 8 a 60 cartas.');
      const ids = itens.map((q) => skDe(q[0])).filter(Boolean),
        fe = (await feiras(true)).filter((e) => e && e.fim > Date.now()).find((e) => arr(e.itens).some((q) => ids.includes(String(q[0]).slice(2)))),
        outro = noAr.find((e) => e !== era && arr(e.itens).some((q) => ids.includes(String(q[0]).slice(2))));
      if (fe || outro) throw new Erro(400, 'Tem skin aí que está no ' + (fe || outro).nome + '. Encerre ele antes.');
      const ev = era || { id: novoId().replace(/[^\w-]/g, ''), ini: Date.now() };
      Object.assign(ev, {
        nome: limpaTxt(b.nome, 28) || 'Royale',
        fim: Date.now() + Math.max(1, Math.min(60, +b.dias || 14)) * 864e5,
        moeda,
        p1,
        gar,
        cor: /^#[0-9a-f]{6}$/i.test(String(b.cor || '')) ? String(b.cor) : '#ffc83a',
        cen: RX_CEN.includes(b.cen) ? b.cen : 'ouro',
        itens,
      });
      // cada skin nova fica num lugar por vez
      const c = await skinsCfg(true),
        v = { on: Object.assign({}, c.on), ja: [...new Set(c.ja.concat(moeda === 'd' ? [] : ids))] },
        X = Object.assign({}, await lojaExtra(true));
      let mexeuX = false;
      for (const id of ids) {
        delete v.on[id];
        if (X[skKey(id)]) delete X[skKey(id)], (mexeuX = true);
      }
      await royalesSalva(era ? RL : RL.concat(ev));
      await skinsSalva(v);
      if (mexeuX) {
        await XB.c.set('loja_extra', X);
        LJX.v = X;
        LJX.t = Date.now();
      }
      for (const S of porConta.values()) for (const k of S) send(k, { t: 'ev' });
      console.log('🃏 royale próprio', era ? 'editado' : 'criado', ev.id, ev.nome, moeda, p1, gar, itens.length);
      return { ok: true, id: ev.id, skins: await skinsPub(), feiras: await feirasNoAr(), royales: await royalesNoAr() };
    }
    if (b.acao === 'royale_tirar') {
      const RL = await royales(true),
        ev = RL.find((e) => e && e.id === String(b.id || '') && e.fim > Date.now());
      if (!ev) throw new Erro(404, 'Royale não encontrado.');
      ev.fim = Date.now() - 1; // fica guardado 30 dias: quem ganhou nos últimos minutos não perde o item
      await royalesSalva(RL.filter((e) => e && e.fim > Date.now() - 30 * 864e5));
      for (const S of porConta.values()) for (const k of S) send(k, { t: 'ev' });
      return { ok: true, skins: await skinsPub(), feiras: await feirasNoAr(), royales: await royalesNoAr() };
    }
    // v203: loja de diamantes — lançar item (escolhe o preço) e tirar
    if (b.acao === 'loja_lista' || b.acao === 'loja_por' || b.acao === 'loja_tirar') {
      const X = Object.assign({}, await lojaExtra(true));
      if (b.acao !== 'loja_lista') {
        const k = String(b.k || ''),
          [cat, id] = k.split(':');
        if (!LOJA_CATS.includes(cat) || !/^[a-z0-9_]{1,40}$/.test(id || '')) throw new Erro(400, 'Item inválido.');
        if (b.acao === 'loja_por') {
          const preco = Math.floor(+b.preco);
          if (!(preco >= 1 && preco <= 99999)) throw new Erro(400, 'Preço inválido (1 a 99.999 diamantes).');
          if (ITENS_D[k]) throw new Erro(400, 'Esse item já está na loja fixa.');
          X[k] = [preco, limpaTxt(b.nome, 40) || id, Date.now()]; // v204: quando lançou (vira banner NOVO NA LOJA)
        } else delete X[k];
        await XB.c.set('loja_extra', X);
        LJX.v = X;
        LJX.t = Date.now();
      }
      return { extra: X, fixos: Object.keys(ITENS_D) };
    }
    // v134: quantos estão online e aviso de atualização
    if (b.acao === 'status') {
      let emSala = 0;
      for (const c of clients.values()) if (c.code) emSala++;
      return { online: clients.size, contas: porConta.size, salas: roomCount(), emSala, v: GAME_VER, rein: REIN.ate > Date.now() ? REIN.ate : 0, numeros: await numerosContas() };
    }
    if (b.acao === 'reinicio' || b.acao === 'reinicio_cancelar') {
      REIN.ate = b.acao === 'reinicio' ? Date.now() + Math.max(1, Math.min(10, Math.floor(+b.min || 3))) * 60e3 : 0;
      for (const c of clients.values()) send(c, { t: 'rein', ate: REIN.ate });
      return { ok: true, rein: REIN.ate };
    }
    if (b.acao === 'correio') return { lista: (await correioGlobal(true)).map(cgPub) };
    // v248: e-mail do Criador
    if (b.acao === 'push_info') {
      const L = await DB.comPush().catch(() => null);
      return { ok: !!VAPID, coluna: !!L, total: L ? L.filter((x) => x.push && !x.banido).length : 0, envio: PUSH_ENVIO };
    }
    if (b.acao === 'push_todos') {
      const t = limpaTxt(b.titulo, 60),
        m = limpaTxt(b.texto, 180);
      if (!t || !m) throw new Erro(400, 'Escreva o título e a mensagem.');
      if (estourou('pushadm', 4, 864e5)) throw new Erro(429, 'Já foram 4 envios hoje. Não exagere pra ninguém desligar as notificações 😉');
      const n = await pushTodos({ t, b: m, tag: 'criador', u: '/?app=1' });
      return { ok: true, msg: '🔔 Enviando pra ' + n + ' celulares...' };
    }
    if (b.acao === 'email_info') {
      const L = MAIL_OK ? await DB.comEmail().catch(() => []) : [];
      return { ok: MAIL_OK, total: L.filter((x) => okEmail(x.email) && !x.banido && !semEmailJogo(x)).length, sairam: L.filter(semEmailJogo).length, envio: EMAIL_ENVIO };
    }
    if (b.acao === 'email_um' || b.acao === 'email_todos') {
      if (!MAIL_OK) throw new Erro(503, 'O e-mail não está configurado no Render (BREVO_KEY e EMAIL_DE).');
      const tit = limpaTxt(b.assunto, 80),
        msg = String(b.msg || '').replace(/\r/g, '').slice(0, 2000).trim(),
        base = siteBase(req);
      if (tit.length < 3) throw new Erro(400, 'Escreva um assunto (3 letras ou mais).');
      if (msg.length < 3) throw new Erro(400, 'Escreva a mensagem.');
      if (b.acao === 'email_um') {
        const a = await alvo(String(b.uid || ''));
        if (!a.email || !okEmail(a.email)) throw new Erro(400, a.nome + ' não tem e-mail na conta.');
        if (semEmailJogo(a)) throw new Erro(400, a.nome + ' pediu pra não receber e-mails.');
        try {
          await mandaEmail(a.email, 'WorldBullet · ' + tit, emailCriadorHtml(a.nome, tit, msg, base, a.uid));
        } catch (e) {
          console.warn('e-mail do Criador:', e.message);
          throw new Erro(503, 'O serviço de e-mail recusou agora. Tente mais tarde.');
        }
        return { ok: true, msg: 'E-mail enviado para ' + a.nome + ' (' + mascara(a.email) + ').' };
      }
      if (EMAIL_ENVIO.on) throw new Erro(409, 'Já tem um envio pra todos acontecendo. Espere terminar.');
      if (estourou('emTodos', 3, 86400e3)) throw new Erro(429, 'Você já mandou 3 e-mails pra todos hoje. Amanhã tem mais.');
      const L = (await DB.comEmail()).filter((x) => okEmail(x.email) && !x.banido && !semEmailJogo(x)).slice(0, 290); // Brevo grátis: 300 por dia
      Object.assign(EMAIL_ENVIO, { on: true, ok: 0, erro: 0, total: L.length, t: Date.now() });
      (async () => {
        for (const x of L) {
          try {
            await mandaEmail(x.email, 'WorldBullet · ' + tit, emailCriadorHtml(x.nome, tit, msg, base, x.uid));
            EMAIL_ENVIO.ok++;
          } catch (e) {
            EMAIL_ENVIO.erro++;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        EMAIL_ENVIO.on = false;
      })();
      return { ok: true, msg: 'Enviando para ' + L.length + ' jogadores (leva uns ' + Math.max(1, Math.ceil((L.length * 0.4) / 60)) + ' min).', envio: EMAIL_ENVIO };
    }
    if (b.acao === 'correio_todos') {
      const msg = limpaTxt(b.msg, 200),
        dias = Math.max(1, Math.min(60, Math.floor(+b.dias || 7)));
      let item;
      if (b.tipo === 'moedas') {
        const n = Math.floor(+b.n);
        if (!(n >= 1 && n <= 1e6)) throw new Erro(400, 'Quantidade de moedas inválida.');
        item = { tipo: 'moedas', n, msg };
      } else if (b.tipo === 'item') {
        const cat = String(b.cat || ''),
          id = limpaTxt(b.id, 40);
        if (!LOJA_CATS.includes(cat) || !id) throw new Erro(400, 'Item inválido.');
        item = { tipo: 'item', cat, item: id, nome: limpaTxt(b.nome, 40), msg };
      } else {
        if (!msg) throw new Erro(400, 'Escreva a mensagem.');
        item = { tipo: 'msg', msg };
      }
      const x = { id: novoId(), ini: Date.now(), fim: Date.now() + dias * 864e5, de: r.nome, item };
      await correioGlobal(true);
      await XB.c.set('correio', CG.list.filter((y) => y && y.fim > Date.now()).concat(x));
      CG.t = 0;
      for (const S of porConta.values()) for (const c of S) send(c, { t: 'ct' }); // quem está online recebe na hora
      return { ok: true, lista: (await correioGlobal(true)).map(cgPub) };
    }
    if (b.acao === 'correio_fim') {
      await correioGlobal(true);
      await XB.c.set('correio', CG.list.filter((y) => y && y.id !== b.id && y.fim > Date.now()));
      CG.t = 0;
      return { ok: true, lista: (await correioGlobal(true)).map(cgPub) };
    }
    // v213: quem está online agora (toca pra abrir a ficha)
    if (b.acao === 'online') {
      const uids = [...porConta.keys()].slice(0, 300),
        L = await DB.many(uids);
      return { lista: L.map((x) => Object.assign({ uid: x.uid, nome: x.nome, vf: x.vf | 0, ch: pfCampo(x, 'ch') }, onlineDe(x.uid) || {})).sort((x, y) => (x.st === y.st ? String(x.nome).localeCompare(String(y.nome)) : x.st === 'play' ? -1 : 1)) };
    }
    // v213: procurar jogador pelo nick (pedaço do nome)
    if (b.acao === 'buscar') {
      const q = limpaTxt(b.q, 20);
      if (!q || q.length < 2) throw new Erro(400, 'Digite pelo menos 2 letras do nick.');
      const L = DB.byNomeParte ? await DB.byNomeParte(q) : await DB.byNome(q);
      return { lista: arr(L).slice(0, 20).map((x) => ({ uid: x.uid, nome: x.nome, vf: x.vf | 0, on: !!onlineDe(x.uid) })) };
    }
    // v213: aviso no lobby pra todo mundo
    if (b.acao === 'aviso_por') {
      const txt = limpaTxt(b.txt, 90);
      if (!txt) throw new Erro(400, 'Escreva o aviso.');
      const horas = Math.max(1, Math.min(24 * 14, Math.floor(+b.horas || 24)));
      const v = { id: novoId(), txt, sub: limpaTxt(b.sub, 60), cor: /^#[0-9a-f]{6}$/i.test(String(b.cor || '')) ? b.cor : '#ff6d00', ate: Date.now() + horas * 3600e3, de: r.nome };
      await XB.c.set('aviso_lobby', v);
      await avisoLobby(true);
      for (const S of porConta.values()) for (const c of S) send(c, { t: 'aviso' });
      return { ok: true, aviso: v };
    }
    if (b.acao === 'aviso_tirar') {
      await XB.c.set('aviso_lobby', {});
      await avisoLobby(true);
      for (const S of porConta.values()) for (const c of S) send(c, { t: 'aviso' });
      return { ok: true, aviso: null };
    }
    if (b.acao === 'aviso_ver') return { aviso: await avisoLobby(true) };
    // v213: ver/limpar o chat do Mundo, apagar uma mensagem
    if (b.acao === 'chat_ver') return { mundo: CHAT.mundo.slice(-60) };
    if (b.acao === 'chat_apagar' || b.acao === 'chat_limpar') {
      if (b.acao === 'chat_limpar') CHAT.mundo.splice(0);
      else {
        const i = CHAT.mundo.findIndex((x) => x.id === b.id);
        if (i >= 0) CHAT.mundo.splice(i, 1);
      }
      const pk = pack({ t: 'chat', c: 'apagou', id: b.acao === 'chat_limpar' ? '*' : String(b.id || '') });
      for (const o of clients.values()) send(o, pk);
      return { ok: true, mundo: CHAT.mundo.slice(-60) };
    }
    let a;
    try {
      a = await alvo(String(b.uid || '').replace(/\D/g, ''));
    } catch (e) {
      if (e.sit && String(b.acao || '') === 'ver') return { situacao: Object.assign({ uid: String(b.uid || '').replace(/\D/g, '') }, e.sit) }; // v158
      throw e;
    }
    const ac = String(b.acao || ''),
      de = r.nome,
      msg = limpaTxt(b.msg, 200);
    if (ac === 'ver')
      return {
        jogador: Object.assign(publico(a), { usuario: a.usuario, admin: !!a.admin, banido: !!a.banido, ban: banInfo(a), acesso: arr(a.acesso), criado: a.criado, visto: a.visto, sus: n0(obj(a.stats)._sus), diamantes: n0(a.diamantes), mudo: mudoAte(a) > Date.now() ? mudoAte(a) : 0, est: { kills: n0(obj(a.stats).kills), wins: n0(obj(a.stats).wins), matches: n0(obj(a.stats).matches), coins: n0(obj(a.stats).coins), rp: n0(obj(a.stats).rp), st4: n0(obj(a.stats).st4) } }), // v213: mudo + números
      };
    if (ac === 'silenciar') {
      // v213: sem chat por um tempo (0 = libera)
      if (a.admin) throw new Erro(400, 'Essa conta é de Criador.');
      const h = Math.max(0, Math.min(24 * 30, Math.floor(+b.horas || 0))),
        ev = arr(a.eventos).filter((x) => !/^mudo:/.test(String(x)));
      if (h) ev.push('mudo:' + (Date.now() + h * 3600e3));
      await DB.update(a.uid, { eventos: evCorta(ev, 200) });
      if (h) avisa(a.uid, { t: 'ct', msgSis: '🔇 Você ficou sem chat por ' + (h >= 24 ? Math.round(h / 24) + ' dia(s)' : h + ' hora(s)') + '.' });
    } else if (ac === 'verificar') {
      if (a.admin) throw new Erro(400, 'Essa conta é de Criador.');
      const vf = b.on ? 1 : 0;
      await DB.update(a.uid, vf ? { vf } : { vf, eventos: arr(a.eventos).filter((x) => x !== 'cg:vfkit') }); // v163: se for verificado de novo, o kit chega de novo
      const S = porConta.get(a.uid);
      if (S)
        for (const c of S) {
          c.vf = vf;
          if (c.pr) onPresence(c, c.pr); // todo mundo vê o selo na hora
        }
      if (vf) await daPresente(a, { tipo: 'vf', msg: msg || 'Você ganhou o selo de conta verificada! 💙' }, de);
      else avisa(a.uid, { t: 'ct' });
    } else if (ac === 'moedas') {
      const n = Math.floor(+b.n);
      if (!(n >= 1 && n <= 1e6)) throw new Erro(400, 'Quantidade de moedas inválida.');
      await daPresente(a, { tipo: 'moedas', n, msg }, de);
    } else if (ac === 'xp' || ac === 'pxp' || ac === 'rp' || ac === 'st4') {
      // v233: presentes de progresso (chegam no correio e entram quando a pessoa resgata)
      const lim = { xp: 200000, pxp: 7500, rp: 20000, st4: 200 }[ac],
        n = Math.floor(+b.n);
      // v240: pontos do BR e estrelas do 4v4 também podem ser tirados (n negativo = correção do Criador)
      const tira = (ac === 'rp' || ac === 'st4') && n <= -1 && n >= -lim;
      if (!tira && !(n >= 1 && n <= lim)) throw new Erro(400, 'Quantidade inválida (1 a ' + lim + ').');
      await daPresente(a, { tipo: ac, n, msg }, de);
    } else if (ac === 'item') {
      const cat = String(b.cat || ''),
        id = limpaTxt(b.id, 40);
      if (!LOJA_CATS.includes(cat) || !id) throw new Erro(400, 'Item inválido.'); // v132: emotes também (roupas saíram)
      await daPresente(a, { tipo: 'item', cat, item: id, nome: limpaTxt(b.nome, 40), msg }, de);
    } else if (ac === 'acesso') {
      const tag = String(b.tag || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20);
      if (!tag) throw new Erro(400, 'Nome do acesso inválido.');
      await DB.update(a.uid, { acesso: b.on ? com(a.acesso, tag, 30) : sem(a.acesso, tag) });
      if (b.on) await daPresente(await DB.get(a.uid), { tipo: 'acesso', tag, msg: msg || 'Você ganhou acesso antecipado! 🔑' }, de);
      else avisa(a.uid, { t: 'ct' });
    } else if (ac === 'diamantes') {
      const n = Math.trunc(+b.n);
      if (!n || Math.abs(n) > 1e6) throw new Erro(400, 'Quantidade inválida.');
      // v334: mandou = chega no correio e entra no saldo quando a pessoa coleta; negativo = tira na hora
      if (n > 0) await filaDm(a.uid, () => daPresente(a, { tipo: 'dm', n, msg }, de));
      else {
        await filaDm(a.uid, async () => {
          const r = await DB.get(a.uid);
          await DB.update(a.uid, { diamantes: Math.max(0, n0(r.diamantes) + n) });
        });
        avisa(a.uid, { t: 'ct' });
      }
    } else if (ac === 'msg') {
      if (!msg) throw new Erro(400, 'Escreva a mensagem.');
      await daPresente(a, { tipo: 'msg', msg }, de);
    } else if (ac === 'senha') {
      const nova = String(b.nova || '');
      if (nova.length < 6 || nova.length > 64) throw new Erro(400, 'A senha nova precisa ter de 6 a 64 caracteres.');
      await DB.update(a.uid, { senha: await hashSenha(nova) });
    } else if (ac === 'banir') {
      if (a.admin) throw new Erro(400, 'Não dá para banir um Criador.');
      if (b.on) {
        // v139: suspensão com tempo (horas; 0 = permanente) e motivo
        const motivo = BAN_MOTIVOS[b.motivo] ? b.motivo : '';
        if (!motivo) throw new Erro(400, 'Escolha o motivo da suspensão.');
        const horas = Math.max(0, Math.min(24 * 365, +b.horas || 0)),
          ate = horas ? Date.now() + horas * 3600e3 : 0;
        await DB.update(a.uid, { banido: true, eventos: semBan(a).concat('ban|' + ate + '|' + motivo) });
        // quem estiver jogando recebe o aviso NA HORA e cai para a tela de entrar
        const S = porConta.get(a.uid);
        if (S)
          for (const c of [...S]) {
            send(c, { t: 'ban', ate, motivo });
            setTimeout(() => closeClient(c), 400);
          }
      } else await DB.update(a.uid, { banido: false, eventos: semBan(a) });
    } else throw new Erro(400, 'Ação desconhecida.');
    return { ok: true, jogador: publico(await DB.get(a.uid)) };
  },
};
// ---- Política de privacidade e regras (link no jogo e para a Play Store) ----
const CONTATO = envLimpo('CONTATO'); // seu e-mail ou @ para contato (variável no Render)
function paginaPrivacidade() {
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const ct = CONTATO ? esc(CONTATO) : 'o Criador do jogo (pelo próprio jogo)';
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WorldBullet · Privacidade e regras</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:0 auto;padding:24px 18px 60px;background:#120c26;color:#eee}
h1{color:#ffc928;font-style:italic}h2{color:#ffc928;margin-top:28px;font-size:19px}a{color:#ffc928}li{margin:4px 0}small{color:#aaa}</style></head><body>
<h1>WorldBullet — Privacidade e regras</h1><small>Última atualização: dezembro de 2026</small>
<h2>O que guardamos</h2><p>Só quando você cria uma conta:</p><ul>
<li><b>Nome de usuário e apelido</b> que você escolheu (o apelido e o ID aparecem para outros jogadores, no ranking e na lista de amigos).</li>
<li><b>Senha</b> — guardada embaralhada (hash scrypt). Ninguém consegue ler, nem o Criador.</li>
<li><b>Progresso do jogo</b>: moedas, itens, personagens, patentes, partidas, abates e vitórias.</li>
<li><b>Amigos, pedidos de amizade e presentes</b> recebidos.</li>
<li>Datas de criação da conta e do último acesso.</li>
<li><b>E-mail (opcional)</b> — só se você colocar, e só é usado para mandar o código de trocar a senha (o envio é feito pelo serviço de e-mail Brevo).</li>
<li><b>Compras de diamantes</b>: número do pedido, pacote, valor e data. O pagamento é feito no <b>Google Play</b> (no app) ou no <b>Mercado Pago</b>: dados de cartão e Pix ficam lá, nunca passam pelo jogo.</li>
<li><b>Guilda</b> e mensagens do chat da guilda (os membros veem). <b>Denúncias</b> que você fizer (só o Criador vê).</li><li><b>Chat do Mundo e com amigos</b>: as últimas mensagens ficam só na memória do servidor (somem quando ele reinicia). Links, e-mails, telefones e palavrões são bloqueados automaticamente. Você pode denunciar e bloquear qualquer jogador.</li><li><b>Partidas online</b>: sua posição, vida e ações na partida são enviadas aos outros jogadores da mesma sala enquanto vocês jogam (não ficam guardadas).</li></ul>
<p><b>Erros do jogo (sem precisar de conta)</b>: quando o jogo dá erro, trava ou fecha sozinho, o aparelho avisa o servidor com a mensagem do erro, a versão do jogo, a qualidade dos gráficos e o modelo do aparelho (nome, placa de vídeo e memória). Isso é guardado somado, <b>sem o seu nome, a sua conta ou o seu endereço de internet</b>, e serve só pra consertar o jogo.</p>
<p>Não pedimos telefone, nome verdadeiro, localização nem fotos (o e-mail é opcional). Não tem anúncios nem rastreamento de terceiros. Sem conta, o progresso fica só no seu aparelho.</p>
<h2>Para que usamos</h2><ul><li>Salvar seu progresso e deixar você entrar em qualquer aparelho.</li><li>Mostrar o ranking, os amigos online e os convites para sala.</li><li>Evitar trapaça (o servidor confere se os números do jogo são possíveis).</li></ul>
<p>Seus dados <b>não são vendidos nem passados</b> para ninguém. Eles ficam guardados nos serviços que hospedam o jogo (Render, servidor do jogo, e Supabase, banco de dados).</p>
<h2>Menores de idade</h2><p>Se você tem menos de 12 anos, crie a conta junto com seu pai, mãe ou responsável. Nunca use seu nome completo, endereço ou telefone como nome de usuário ou apelido.</p>
<h2>Excluir sua conta</h2><p>No jogo: toque no seu nome lá em cima → <b>Perfil</b> → <b>Excluir conta</b> → digite sua senha. A conta, o progresso e as amizades são apagados <b>na hora e para sempre</b>. Se não conseguir entrar, fale com ${ct} informando seu nome de usuário.</p>
<h2>Seus direitos (LGPD)</h2><p>Você pode pedir para ver, corrigir ou apagar seus dados a qualquer momento: fale com ${ct}.</p>
<h2>Compras</h2><p>No app da Google Play, as compras de diamantes são feitas e cobradas pelo próprio Google. Diamantes compram só itens escolhidos (você vê o item antes). Não existe caixa ou roleta paga com dinheiro. Menores de 18 anos só compram com autorização do pai, mãe ou responsável. Problema com uma compra? Fale com ${ct} informando o número do pedido.</p>
<h2>Regras do jogo</h2><ul><li>Proibido usar trapaça, programas ou alterar o jogo para ganhar moedas, pontos ou vantagem.</li><li>Respeite os outros jogadores: nada de apelidos ofensivos, preconceito ou ameaças.</li><li>Não compartilhe sua senha. Não tente entrar na conta dos outros.</li><li>Quem quebrar as regras pode ter os pontos cortados ou a conta <b>banida</b>.</li></ul>
<h2>Contato</h2><p>${ct}</p></body></html>`;
}
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
function responde(res, st, o) {
  const h = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS);
  let b = Buffer.from(String(JSON.stringify(o)));
  // v323: resposta grande vai compactada (gasta bem menos internet)
  if (b.length > 900 && res.req && /\bgzip\b/.test(res.req.headers['accept-encoding'] || '')) {
    b = zlib.gzipSync(b, { level: 6 });
    h['Content-Encoding'] = 'gzip';
    h.Vary = 'Accept-Encoding';
  }
  res.writeHead(st, h);
  res.end(b);
}
// ---------------- v199: CHAT (Mundo + Amigos) ----------------
// fica na memória do servidor (reiniciou, começa de novo)
const CHAT = { mundo: [], pv: new Map() };
const CHAT_RUIM = ['porra', 'caralho', 'krl', 'crl', 'merda', 'puta', 'puto', 'putinha', 'fdp', 'vsf', 'vtnc', 'tnc', 'pqp', 'buceta', 'bct', 'arrombado', 'arrombada', 'viado', 'viadinho', 'cuzao', 'cuzão', 'desgraçado', 'desgracado', 'otario', 'otário', 'retardado', 'retardada', 'piranha', 'vagabunda', 'vagabundo', 'corno', 'pau no cu', 'filho da puta', 'foda', 'foder', 'fodase', 'foda-se'];
const CHAT_RE = new RegExp('(^|[^a-zà-ú])(' + CHAT_RUIM.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?=$|[^a-zà-ú])', 'gi');
function chatLimpa(t) {
  let m = limpaTxt(t, 120).replace(/\s+/g, ' ');
  // nada de link, telefone, @ de rede social ou e-mail (ninguém leva ninguém pra fora do jogo)
  m = m
    .replace(/\S+@\S+\.\S+/g, '***')
    .replace(/(https?:\/\/|www\.)\S*/gi, '***')
    .replace(/\b[\w-]+\.(com|net|org|br|gg|io|me|ly|xyz|app|site|link|tk|co)\b(\/\S*)?/gi, '***')
    .replace(/(\+?\d[\d\s().-]{7,}\d)/g, '***')
    .replace(/(^|\s)@[\w.]{3,}/g, '$1***');
  m = m.replace(CHAT_RE, (x, a, w) => a + w[0] + '*'.repeat(Math.max(1, w.length - 1)));
  return m.trim();
}
const pvChave = (a, b) => (a < b ? a + ':' + b : b + ':' + a);
const chatId = () => crypto.randomBytes(4).toString('hex');
API.chat = async function (b) {
  const ac = String(b.acao || 'ler');
  if (ac === 'ler') {
    let r = null;
    try {
      r = b.token ? await quem(b) : null;
    } catch (e) {}
    const out = { mundo: CHAT.mundo.slice(-50), pv: [] };
    if (r)
      for (const f of arr(r.amigos)) {
        const L = CHAT.pv.get(pvChave(r.uid, f));
        if (L && L.length) out.pv.push({ com: f, msgs: L.slice(-40) });
      }
    return out;
  }
  const r = await quem(b);
  const mu = mudoAte(r); // v213
  if (mu > Date.now()) throw new Erro(403, '🔇 Você está sem chat até ' + new Date(mu).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + '.');
  const m = chatLimpa(b.m);
  if (!m || m.replace(/\*/g, '').trim().length === 0) throw new Erro(400, 'Escreva a mensagem.');
  if (ac === 'mundo') {
    if (estourou('chm:' + r.uid, 1, 3000) || estourou('chm2:' + r.uid, 12, 60e3)) throw new Erro(429, 'Calma! Espere uns segundinhos pra mandar de novo.');
    const msg = { id: chatId(), u: r.uid, n: r.nome, vf: r.vf | 0, m, t: Date.now() };
    CHAT.mundo.push(msg);
    if (CHAT.mundo.length > 80) CHAT.mundo.splice(0, CHAT.mundo.length - 80);
    const pk = pack({ t: 'chat', c: 'mundo', msg });
    for (const o of clients.values()) send(o, pk);
    return { ok: true, msg };
  }
  if (ac === 'pv') {
    const para = String(b.uid || '');
    if (!arr(r.amigos).includes(para)) throw new Erro(403, 'Só dá pra mandar mensagem pra amigos.');
    if (estourou('chp:' + r.uid, 30, 60e3)) throw new Erro(429, 'Calma! Muitas mensagens seguidas.');
    const a = await alvo(para);
    const msg = { id: chatId(), u: r.uid, n: r.nome, vf: r.vf | 0, para, m, t: Date.now() };
    if (!bloqueou(a, r.uid)) {
      const k = pvChave(r.uid, para);
      const L = CHAT.pv.get(k) || [];
      L.push(msg);
      if (L.length > 60) L.splice(0, L.length - 60);
      CHAT.pv.delete(k);
      CHAT.pv.set(k, L);
      if (CHAT.pv.size > 5000) CHAT.pv.delete(CHAT.pv.keys().next().value); // a conversa mais antiga sai
      avisa(para, { t: 'chat', c: 'pv', msg });
    }
    avisa(r.uid, { t: 'chat', c: 'pv', msg }); // seus outros aparelhos
    return { ok: true, msg };
  }
  throw new Erro(400, 'Ação desconhecida.');
};
function apiHttp(req, res, url) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    return res.end();
  }
  const nome = url.slice(5),
    fn = Object.prototype.hasOwnProperty.call(API, nome) ? API[nome] : null;
  if (!fn || req.method !== 'POST') return responde(res, 404, { erro: 'Não encontrado' });
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
  if (estourou('ip:' + ip, 240, 60e3)) return responde(res, 429, { erro: 'Muitos pedidos. Espere um pouco.' });
  let n = 0;
  const parts = [];
  req.on('data', (d) => {
    n += d.length;
    if (n > 200 * 1024) {
      responde(res, 413, { erro: 'Grande demais.' });
      req.destroy();
    } else parts.push(d);
  });
  req.on('end', async () => {
    if (res.writableEnded) return;
    let b;
    try {
      b = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
      if (!b || typeof b !== 'object') throw 0;
    } catch (e) {
      return responde(res, 400, { erro: 'Pedido inválido.' });
    }
    try {
      responde(res, 200, await fn(b, ip, req));
    } catch (e) {
      if (e instanceof Erro) return responde(res, e.st, Object.assign({ erro: e.message }, e.extra || {}));
      console.warn('api', nome, e.message);
      DIAG = { ok: false, msg: explicaErro(e) };
      console.warn('Contas (banco):', DIAG.msg);
      responde(res, 503, { erro: 'O banco de contas não respondeu. (Dono do jogo: abra /status para ver o motivo.)' });
    }
  });
}
// conexão do jogo diz de qual conta é (o selo e o "online" vêm daqui, não do jogo)
async function wsAuth(c, tk) {
  const sai = () => {
    if (c.uid && porConta.has(c.uid)) porConta.get(c.uid).delete(c);
    c.uid = null;
    c.vf = 0;
  };
  if (!tk) return sai();
  const T = leTokenS(tk),
    uid = T && T.u;
  let r = null;
  try {
    r = uid ? await contaDoToken(uid) : null;
  } catch (e) {}
  // v285: uma sessão por conta
  let sc = 'ok';
  if (r)
    try {
      sc = await sessConfere(r.uid, T.s);
    } catch (e) {}
  if (!c.alive) return;
  if (sc === 'outro') {
    sai();
    return send(c, { t: 'auth', ok: false, outro: true });
  }
  let B = null;
  if (r && r.banido)
    try {
      r = await banChk(r); // suspensão acabou? libera
    } catch (e) {
      B = (e.extra && e.extra.ban) || { ate: 0, motivo: '' };
    }
  if (!c.alive) return;
  if (!r || r.banido || B) {
    sai();
    return send(c, B ? { t: 'auth', ok: false, ban: B } : { t: 'auth', ok: false });
  }
  sai();
  // v285: a mesma conta aberta em outra aba/janela/aparelho: a outra conexão cai
  for (const o of porConta.get(r.uid) || []) {
    if (o === c) continue;
    // v288: a mesma página (conexão da sala + do lobby) não derruba ela mesma
    const mesma = o.sess === T.s;
    if (mesma && (!o.cid || !c.cid || o.cid === c.cid)) continue;
    send(o, { t: 'outro', mesma });
    porConta.get(r.uid).delete(o);
    o.uid = null;
    o.vf = 0;
  }
  c.sess = T.s;
  c.uid = r.uid;
  c.vf = r.vf | 0;
  c.bdw = !!(r.admin || arr(r.itens_pagos).includes('e:bandeirao_wb')); // v263
  c.ldT = !!r.admin;
  c.ld = new Set(arr(r.itens_pagos).map((k) => String(k).slice(2)).filter((x) => LD_ID.test(x))); // v339
  if (!porConta.has(r.uid)) porConta.set(r.uid, new Set());
  porConta.get(r.uid).add(c);
  send(c, { t: 'auth', ok: true, vf: c.vf });
  if (c.pr) onPresence(c, c.pr);
}

server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if ((req.url || '').split('?')[0] !== '/ws' || !key) return sock.destroy();
  if (clients.size >= MAX_PLAYERS) {
    sock.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    return;
  }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  // compactação (permessage-deflate): mensagens de ~1 KB viram ~250 bytes
  const deflate = /permessage-deflate/.test(req.headers['sec-websocket-extensions'] || '');
  sock.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
      accept +
      (deflate ? '\r\nSec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover' : '') +
      '\r\n\r\n',
  );
  sock.setNoDelay(true);
  const c = { id: 'j' + nextId++, sock, alive: true, deflate, pr: null, code: null, buf: Buffer.alloc(0), frag: [], fragZ: false, rateT: 0, rateN: 0, seen: Date.now() };
  clients.set(c.id, c);
  // boas-vindas: seu número e o resumo de quem já está no servidor
  send(c, { t: 'hi', id: c.id, n: clients.size, v: GAME_VER, rein: REIN.ate > Date.now() ? REIN.ate : 0 });
  for (const o of clients.values()) if (o !== c && o.pr) send(c, { t: 'p', id: o.id, pr: light(o.pr) });
  broadcastCount();

  sock.on('data', (chunk) => {
    c.seen = Date.now();
    c.buf = Buffer.concat([c.buf, chunk]);
    while (c.buf.length >= 2) {
      const b0 = c.buf[0],
        b1 = c.buf[1],
        fin = (b0 & 0x80) !== 0,
        op = b0 & 0x0f,
        masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f,
        off = 2;
      if (len === 126) {
        if (c.buf.length < 4) return;
        len = c.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (c.buf.length < 10) return;
        const big = c.buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MSG)) return closeClient(c);
        len = Number(big);
        off = 10;
      }
      if (len > MAX_MSG || !masked) return closeClient(c); // navegador sempre manda mascarado
      if (c.buf.length < off + 4 + len) return;
      const mask = c.buf.slice(off, off + 4),
        data = Buffer.from(c.buf.slice(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      c.buf = c.buf.slice(off + 4 + len);
      if (op === 0x8) return closeClient(c); // fechou
      if (op === 0x9) {
        // ping -> pong
        try {
          const h = Buffer.from([0x8a, data.length]);
          sock.write(Buffer.concat([h, data]));
        } catch (e) {}
        continue;
      }
      if (op === 0xa) continue; // pong
      if (op === 0x1 || op === 0x0) {
        if (op === 0x1) c.fragZ = (b0 & 0x40) !== 0; // primeiro pedaço diz se veio compactada
        c.frag.push(data);
        if (c.frag.reduce((a, b) => a + b.length, 0) > MAX_MSG) return closeClient(c);
        if (fin) {
          let body = Buffer.concat(c.frag);
          c.frag = [];
          if (c.fragZ) {
            try {
              body = zlib.inflateRawSync(Buffer.concat([body, TAIL]), { maxOutputLength: MAX_MSG * 4, finishFlush: zlib.constants.Z_SYNC_FLUSH });
            } catch (e) {
              return closeClient(c);
            }
          }
          onMessage(c, body.toString('utf8'));
        }
      }
    }
  });
  sock.on('close', () => closeClient(c));
  sock.on('error', () => closeClient(c));
});

// derruba quem sumiu sem avisar (celular sem sinal)
setInterval(() => {
  const now = Date.now();
  for (const c of clients.values()) if (now - c.seen > 30000) closeClient(c);
}, 10000);

server.listen(PORT, () => console.log('WorldBullet no ar na porta ' + PORT));
// despertador próprio: enquanto está acordado, o servidor chama o próprio /ping pela internet a cada 10 min
// (o Render só dorme depois de 15 min sem visita). O cron-job.org fica só para acordar se ele dormir.
const AUTO_URL = (process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
if (AUTO_URL) {
  setInterval(() => {
    try {
      require('https')
        .get(AUTO_URL + '/ping?auto=1', (r) => r.resume())
        .on('error', () => {});
    } catch (e) {}
  }, 10 * 60 * 1000);
}
