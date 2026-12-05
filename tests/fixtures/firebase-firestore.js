// In-memory Firestore test double. Seed with window.__FAKE_DB__ = { collection: { docId: data } }
// before the app loads; inspect window.__fakeDb afterwards. Supports what js/app.js uses.
const db = window.__fakeDb = {};
for (const [col, docs] of Object.entries(window.__FAKE_DB__ ?? {})) db[col] = new Map(Object.entries(docs));
const subs = {};
let nextId = 1;
const docsOf = col => [...(db[col] ?? new Map()).entries()].map(([id, data]) => ({ id, data: () => data }));
const emit = col => (subs[col] ?? []).forEach(cb => cb({ docs: docsOf(col) }));
const now = () => { const d = new Date(); return { toDate: () => d, toMillis: () => d.getTime() }; };
const write = (ref, data, opts) => {
    db[ref.col] ??= new Map();
    db[ref.col].set(ref.id, opts?.merge ? { ...db[ref.col].get(ref.id), ...data } : { ...data });
};

export const getFirestore = () => ({});
export const collection = (_db, col) => ({ col });
export const doc = (_db, col, id) => ({ col, id });
export const query = c => c;
export const where = () => null;
export const serverTimestamp = now;
export const onSnapshot = (q, cb) => { (subs[q.col] ??= []).push(cb); setTimeout(() => cb({ docs: docsOf(q.col) })); return () => {}; };
export const getDocs = async q => ({ docs: docsOf(q.col) });
export const setDoc = async (ref, data, opts) => { write(ref, data, opts); emit(ref.col); };
export const addDoc = async (c, data) => { const ref = { col: c.col, id: `auto${nextId++}` }; write(ref, data); emit(c.col); return ref; };
export const deleteDoc = async ref => { db[ref.col]?.delete(ref.id); emit(ref.col); };
export const writeBatch = () => {
    const ops = [];
    return {
        set: (ref, data, opts) => ops.push(() => write(ref, data, opts)),
        delete: ref => ops.push(() => db[ref.col]?.delete(ref.id)),
        commit: async () => { ops.forEach(op => op()); new Set(ops.length ? Object.keys(db) : []).forEach(emit); },
    };
};
