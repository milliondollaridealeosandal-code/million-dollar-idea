function setUnavailable(message) {
  const status = document.querySelector('#formStatus');
  if (status) {
    status.textContent = message;
    status.classList.add('is-error');
  }
  document.querySelectorAll('#authForm button, .provider-button').forEach(button => { button.disabled = true; });
}

try {
  const mdiAuth = await import('./mdi-auth-core.js?v=20261029-1');
  if (!mdiAuth.firebaseConfigured) {
    setUnavailable('Sign-in is temporarily unavailable. Please try again shortly.');
  } else {
    window.mdiAuthClient = Object.freeze({
      firebaseConfigured: true,
      auth: mdiAuth.auth,
      authReady: mdiAuth.authReady,
      authStateReady: mdiAuth.authStateReady,
      watchAuth: mdiAuth.subscribeAuth,
      getOAuthRedirectResult: mdiAuth.getOAuthRedirectResult,
      emailSignIn: mdiAuth.emailSignIn,
      emailSignUp: mdiAuth.emailSignUp,
      sendReset: mdiAuth.sendReset,
      providerSignIn: mdiAuth.providerSignIn,
      getFounderProfile: mdiAuth.getFounderProfile,
      isMdiAdmin: mdiAuth.isMdiAdmin,
      getMdiAccess: mdiAuth.getMdiAccess
    });
    await import('./auth.js?v=20261120-1');
  }
} catch (error) {
  console.error('Authentication could not be initialized.', error);
  setUnavailable('The sign-in service could not load. Check your connection and reload this page.');
}
