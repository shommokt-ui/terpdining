import { useLanguage } from '../context/LanguageContext';
import AuthBackLink from '../components/AuthBackLink';
import AuthLink from '../components/AuthLink';
import { useState } from 'react';
import { apiPost } from '../api';

export default function ForgotPasswordPage() {
  const { t } = useLanguage();
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await apiPost('/api/auth/forgot-password', { email });
      setSubmitted(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-[calc(100vh-5.5rem)] flex items-center justify-center px-4">
      <div className="umd-card rounded-2xl w-full max-w-md p-8">
        <AuthBackLink />
        <h1 className="text-3xl umd-hero-title mb-1">{t("Forgot password")}</h1>
        <p className="text-umd-body text-sm mb-6">
          {t("We'll send you a reset link if an account with that email exists.")}
        </p>

        {submitted ? (
          <div className="space-y-4">
            <div className="bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800/50 text-green-800 dark:text-green-300 text-sm rounded-lg px-4 py-3">
              {t('If {email} is registered, a reset link is on its way. Check your inbox (and spam folder).', { email })}
            </div>
            <AuthLink
              to="/login"
              className="block text-center text-sm font-semibold text-umd-red hover:underline"
            >
              {t("Back to sign in")}
            </AuthLink>
          </div>
        ) : (
          <>
            {error && (
              <div className="bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-sm rounded-lg px-4 py-3 mb-4">{t(error)}</div>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-umd-black mb-1">{t("Email")}</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="bg-white dark:bg-[#1c1c1c] text-umd-black w-full border border-umd-gray rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-umd-red focus:border-transparent"
                  placeholder="terp@umd.edu"
                  autoFocus
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full bg-umd-red hover:bg-umd-red-dark text-white font-semibold py-2.5 rounded-lg transition-colors disabled:opacity-50"
              >
                {t(loading ? 'Sending...' : 'Send reset link')}
              </button>
            </form>
            <p className="mt-6 text-center text-sm text-umd-body">
              {t("Remembered it?")}{' '}
              <AuthLink to="/login" className="text-umd-red font-semibold hover:underline">
                {t("Sign in")}
              </AuthLink>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
