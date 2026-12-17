// What the models learned (learning.json, written hourly by GitHub Actions in worker/learn.js) and the
// station photos (photos/photos.json), each fetched once per page.
import { asset, STATIC } from "../data.js";

let learning = null;
let photos = null;
const json = (url) =>
  fetch(url)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

/** learning.json, or null where the build has none. */
export const getLearning = () => (learning ??= STATIC ? json(asset("data/live/learning.json")) : Promise.resolve(null));

/** Station photos by station id: {file, small, caption, alt, taken, credit}; {} when there are none. */
export const getPhotos = () =>
  (photos ??= json(asset("photos/photos.json")).then((j) => {
    const list = Array.isArray(j) ? j : j?.photos || [];
    return Object.fromEntries(
      list
        .filter((p) => p?.id && p?.file)
        .map((p) => [p.id, { ...p, url: asset(`photos/${p.file}`), small: asset(`photos/${p.small || p.file_small || p.file.replace(/\.jpg$/i, "_640.jpg")}`) }]),
    );
  }));

/** "2026-09-21" -> "21 Sep 2026" (dates in sentences). */
export const photoDate = (ymd) => {
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return /^\d{4}-\d{2}-\d{2}/.test(ymd || "") ? `${Number(ymd.slice(8, 10))} ${M[Number(ymd.slice(5, 7)) - 1]} ${ymd.slice(0, 4)}` : ymd || "";
};
