/** Code de sortie par lequel app.ts demande à main.ts de le relancer. */
export const RESTART_CODE = 75;
/** Vrai si le serveur a été lancé par main.ts (et pas directement, comme avec npm run dev). */
export const canRestart = () => typeof process.send === 'function' && !process.env.GOGOAI_NO_RESTART;
