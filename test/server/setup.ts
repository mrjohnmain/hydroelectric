// Shared setup entry: the DOM shims in ../setup.ts only make sense (and only load) under jsdom.
if (typeof window !== 'undefined') await import('../setup');
export {};
