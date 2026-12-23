// Runs in the page when the icon is first pressed. After that `background.ts` calls the function left here.
import "./firefox.ts";
import { toggle } from "./picker.ts";

Object.assign(globalThis, { clipTrimmer: toggle });
toggle();
