// UI SDK calls this one without its window, which Firefox refuses in an extension's scripts.
// Has to be loaded before UI SDK. The page itself keeps its own.
window.requestIdleCallback &&= window.requestIdleCallback.bind(window);

export {};
