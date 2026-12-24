// Runs in the page when the icon is first pressed. After that `background.ts` calls the function left here.
import { leave, takeOver, toggle } from "./picker.ts";

const before = (globalThis as { klisha?: { leave: typeof leave } }).klisha;
Object.assign(globalThis, { klisha: Object.assign(toggle, { leave }) });
if (process.env.DEV && before) takeOver(before.leave()); else toggle();
