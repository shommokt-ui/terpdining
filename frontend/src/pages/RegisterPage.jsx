import { useLanguage } from '../context/LanguageContext';
import { authReturnTo } from '../lib/authNavigation';
import AuthBackLink from '../components/AuthBackLink';
import AuthLink from '../components/AuthLink';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiPost } from '../api';

export default function RegisterPage() {
  const { t } = useLanguage();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { login } = useAuth();
  const requestRef = useRef(null);
  // Leaving an account form must also cancel its pending sign-in response.
  useEffect(() => () => requestRef.current?.abort(), []);
  const navigate = useNavigate();
  const location = useLocation();

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (loading) return;
    setLoading(true);
    const controller = new AbortController();
    requestRef.current = controller;
    try {
      const data = await apiPost('/api/auth/register', { email, password }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      login(data.access_token, data.user);
      navigate(authReturnTo(location), { replace: true });
    } catch (err) {
      if (!controller.signal.aborted) setError(err.message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <div className="min-h-[calc(100vh-5.5rem)] flex items-center justify-center px-4">
      <div className="umd-card rounded-2xl w-full max-w-md p-8">
        <AuthBackLink />
        <h1 className="text-3xl umd-hero-title mb-1">{t("Create your account")}</h1>
        <p className="text-umd-body text-sm mb-6">{t("Get started with TerpDining")}</p>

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
            />
          </div>
          <div>
            <label className="block text-sm font-semibold text-umd-black mb-1">{t("Password")}</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="bg-white dark:bg-[#1c1c1c] text-umd-black w-full border border-umd-gray rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-umd-red focus:border-transparent"
            />
          </div>
          <div>
            <label className="block text-sm font-semibold text-umd-black mb-1">{t("Confirm password")}</label>
            <input
              type="password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className={`bg-white dark:bg-[#1c1c1c] text-umd-black w-full border rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-umd-red focus:border-transparent ${
                confirmPassword && confirmPassword !== password
                  ? 'border-red-500'
                  : 'border-umd-gray'
              }`}
            />
            {confirmPassword && confirmPassword !== password && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">{t("Passwords do not match.")}</p>
            )}
          </div>
          <button
            type="submit"
            disabled={loading || !password || password !== confirmPassword}
            className="w-full bg-umd-red hover:bg-umd-red-dark text-white font-semibold py-2.5 rounded-lg transition-colors disabled:opacity-50"
          >
            {t(loading ? 'Creating account...' : 'Create Account')}
          </button>
        </form>

        <p className="mt-3 text-center text-[11px] text-umd-gray-dark">
          {t("By creating an account you agree to our")}{' '}
          <Link to="/terms" className="underline hover:text-umd-red">{t("Terms of Use")}</Link> {t("and")}{' '}
          <Link to="/privacy" className="underline hover:text-umd-red">{t("Privacy Policy")}</Link>.
        </p>

        <p className="mt-6 text-center text-sm text-umd-body">
          {t("Already have an account?")}{' '}
          <AuthLink to="/login" className="text-umd-red font-semibold hover:underline">
            {t("Sign in")}
          </AuthLink>
        </p>
      </div>
    </div>
  );
}
