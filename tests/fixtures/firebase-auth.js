// Test double for firebase-auth: signs in immediately.
export const getAuth = () => ({});
export const signInAnonymously = () => {};
export const onAuthStateChanged = (_auth, cb) => setTimeout(() => cb({ uid: 'test-user' }));
