export const REACTIONS = ['❤️', '😂', '😱'];

/** Reações que sobem flutuando pela tela. */
export function createReactions(layer) {
  function spawn(emoji) {
    if (!REACTIONS.includes(emoji)) return;
    const el = document.createElement('span');
    el.className = 'floating';
    el.textContent = emoji;
    el.style.left = `${8 + Math.random() * 84}%`;
    el.style.fontSize = `${2 + Math.random() * 1.2}rem`;
    el.style.animationDuration = `${2.6 + Math.random() * 1.2}s`;
    el.style.setProperty('--drift', `${Math.round((Math.random() - 0.5) * 140)}px`);
    el.style.setProperty('--rise', `-${Math.round(layer.clientHeight * 0.75)}px`);
    el.addEventListener('animationend', () => el.remove());
    layer.append(el);
    while (layer.children.length > 40) layer.firstElementChild.remove();
  }
  return { spawn };
}
