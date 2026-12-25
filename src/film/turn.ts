/** On a slow line the films would hold up everything else. So they stand back while the person waits for something. */
let waiting = 0;
const films = new Set<(back: boolean) => void>();
const tell = () => films.forEach((film) => film(waiting > 0));

/** The person waits, until what this gives back is called. */
export function waits(): () => void {
  let on = true;
  waiting++;
  tell();
  return () => {
    if (!on) return;
    on = false;
    waiting--;
    tell();
  };
}
/** Tells a film when it has to stand back and when it is its turn again. */
export function heed(film: (back: boolean) => void): () => void {
  films.add(film);
  film(waiting > 0);
  return () => void films.delete(film);
}
