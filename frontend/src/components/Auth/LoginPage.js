import UiIcon from '../Common/UiIcon';
import React, { useEffect, useState } from 'react';

const LoginPage = ({ login, error, clearError, loading }) => {
  const [credentials, setCredentials] = useState({ username: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => { clearError(); }, [clearError]);

  const handleSubmit = async event => {
    event.preventDefault();
    if (loading) return;
    try {
      await login(credentials.username, credentials.password);
    } catch {
      // AuthContext supplies the error shown alongside the form.
      setShowPassword(false);
    }
  };

  const handleChange = (event) => {
    const { name, value } = event.target;
    setCredentials((previous) => ({
      ...previous,
      [name]: value
    }));
  };

  return (
    <main className="helix-login-page">
      <div className="helix-login-layout">
        <section className="helix-login-aside">
          <div className="helix-branding"><UiIcon name="dna" className="brand-mark" />ДНК Эксперт</div>
          <h1 className="helix-aside-title">Система судебно-генетического анализа</h1>
          <p>Загружайте ДНК-профили из Excel и GeneMapper TXT, сверяйте их с мастер-массивом и проверяйте совпадения с профилями сотрудников.</p>
        </section>

        <section className="helix-login-panel" aria-labelledby="login-title">
          <h2 id="login-title">Вход в систему</h2>
          <form onSubmit={handleSubmit} className="helix-form" aria-busy={loading}>
            {error && (
              <div className="helix-error" role="alert">
                <svg className="helix-error-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
                {error}
              </div>
            )}

            <div className="helix-field">
              <label htmlFor="username" className="helix-label">Имя пользователя</label>
              <div className="helix-input-wrapper">
                <svg className="helix-input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
                <input
                  id="username"
                  type="text"
                  name="username" autoComplete="username"
                  value={credentials.username}
                  onChange={handleChange}
                  className="helix-input form-input form-input-lg"
                  placeholder="Введите имя пользователя"
                  required
                  disabled={loading}
                />
              </div>
            </div>

            <div className="helix-field">
              <label htmlFor="password" className="helix-label">Пароль</label>
              <div className="helix-input-wrapper">
                <svg className="helix-input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  name="password" autoComplete="current-password"
                  value={credentials.password}
                  onChange={handleChange}
                  className="helix-input form-input form-input-lg"
                  placeholder="Введите пароль"
                  required
                  disabled={loading}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="helix-password-toggle btn btn-ghost btn-icon-sm" disabled={loading}
                  aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                >
                  {showPassword ? (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            <button type="submit" disabled={loading} className="helix-submit btn btn-primary btn-lg btn-block">
              <span>{loading ? 'Выполняется вход…' : 'Войти в систему'}</span>
              <svg className="helix-submit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                <polyline points="10 17 15 12 10 7" />
                <line x1="15" y1="12" x2="3" y2="12" />
              </svg>
            </button>
          </form>
        </section>
      </div>
    </main>
  );
};

export default LoginPage;
