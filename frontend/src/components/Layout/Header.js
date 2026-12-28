import { getUserDisplayName } from '../../../../src/utils/userDisplayName';
import React, { useState, useRef, useEffect } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import DepartmentSwitcher from '../Common/DepartmentSwitcher';
import { resolveProfileImportFormat } from '../../../../src/utils/profileImportFormat';
import ThemeSwitcher from '../Common/ThemeSwitcher';
import UiIcon from '../Common/UiIcon';
import PageHelp from '../Common/PageHelp';

const Header = ({ user, onNavigate, onLogout, hasRole }) => {
  const { activeDepartment, workspaceMode, workspaceModeReady } = useAuth();
  const showLegacyPanels = workspaceModeReady && !workspaceMode;
  const displayName = getUserDisplayName(user);
  const isGenetic = workspaceMode || resolveProfileImportFormat(activeDepartment) === 'genetic';
  const [menu, setMenu] = useState(null);
  const [showNavigation, setShowNavigation] = useState(false);
  const navigationToggle = useRef(null);
  const navigation = useRef(null);
  const openMenu = useRef(null);
  const activePath = workspaceMode && window.location.pathname === '/dashboard' ? '/analysis' : window.location.pathname;
  const isActive = path => path === activePath;
  const navigate = path => {
    setMenu(null);
    setShowNavigation(false);
    onNavigate(path);
  };

  useEffect(() => {
    if (!menu && !showNavigation) return;
    const dismissOutside = ({ target }) => {
      if (!openMenu.current?.contains(target)) setMenu(null);
      if (!navigation.current?.contains(target) && !navigationToggle.current?.contains(target)) {
        setShowNavigation(false);
      }
    };
    const escape = event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (menu) {
        openMenu.current?.querySelector('button')?.focus();
        setMenu(null);
      } else {
        navigationToggle.current?.focus();
        setShowNavigation(false);
      }
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
      document.removeEventListener('keydown', escape);
    };
  }, [menu, showNavigation]);

  const admin = hasRole('admin');
  const system = user?.role === 'system_administrator';
  const search = { path: '/master-object-search', label: 'Поиск объектов', icon: 'search' };
  const upload = { path: '/upload', label: 'Загрузка', icon: 'upload' };
  const mainItems = workspaceMode ? [
    { path: '/analysis', label: 'Мои генотипы', icon: 'grid' },
    upload,
    search
  ] : [
    { path: '/dashboard', label: 'Главная', icon: 'home' },
    { path: '/tasks', label: 'Задачи', icon: 'file' },
    { path: '/analysis', label: admin ? 'Анализ' : 'Анализ генотипов', icon: 'grid' },
    ...(admin ? [{ path: '/profiles', label: 'Профили', icon: 'layers' }, search] : [search, upload])
  ];
  if (isGenetic) {
    mainItems.push({ path: '/excel-converter', label: 'Конвертер', title: 'Конвертер профилей', icon: 'file' });
    if (['admin', 'system_administrator', 'department_head', 'user_analyst', 'analyst'].includes(user?.role)) {
      mainItems.push({ path: '/probability', label: 'Вероятность', icon: 'calculator' });
    }
  }
  if (workspaceMode) mainItems.push({ path: '/tasks', label: 'Архив задач', icon: 'archive' });

  const adminSystemMenu = [
    { path: '/users', label: 'Пользователи', icon: 'users' },
    { path: '/staff-profiles', label: 'ДНК-профили сотрудников', icon: 'layers' },
    { path: '/organizations', label: 'Организации', icon: 'building' },
    { path: '/departments', label: 'Отделы', icon: 'building' },
    { path: '/expert-groups', label: 'Экспертные группы', icon: 'users' },
    { path: '/admin-dashboard', label: 'Аналитика', icon: 'chart' },
    { path: '/admin/master-array-export', label: 'Экспорт мастер-массива', icon: 'download' },
    { path: '/admin/migration-export', label: 'Выгрузка для переноса', icon: 'archive' },
    { path: '/admin/database-maintenance', label: 'Очистка данных', icon: 'delete' }
  ];

  const settings = [
    ...(showLegacyPanels ? [{ path: '/settings/panels', label: 'Панели', icon: 'layers' }] : []),
    { path: '/settings/allele-references', label: 'Генетические справочники', icon: 'book' },
    ...(workspaceMode ? [{ path: '/settings/night-search', label: 'Ночная сверка', icon: 'settings' }] : [])
  ];

  const link = (item, nested = false) => (
    <button key={item.path} title={item.title || item.label} type="button"
      aria-current={isActive(item.path) ? 'page' : undefined}
      onClick={() => navigate(item.path)}
      className={`${nested ? 'dropdown-item' : 'nav-link'}${isActive(item.path) ? ' active' : ''}`}>
      <UiIcon name={item.icon} className="nav-icon" />
      <span className={nested ? 'dropdown-item-label' : undefined}>{item.label}</span>
    </button>
  );

  const dropdown = (key, title, icon, items) => (
    <div className="nav-dropdown" ref={menu === key ? openMenu : null}>
      <button type="button" className={`nav-link dropdown-trigger${items.some(item => isActive(item.path)) ? ' active' : ''}`}
        title={title} aria-expanded={menu === key} aria-controls={menu === key ? key + '-menu' : undefined}
        onClick={() => setMenu(menu === key ? null : key)}>
        <UiIcon name={icon} className="nav-icon" /><span>{title}</span>
        <UiIcon name="chevron" className="dropdown-arrow" />
      </button>
      {menu === key && <div className="dropdown-menu" id={key + '-menu'}>
        {items.map(item => link(item, true))}
      </div>}
    </div>
  );

  return (
    <header className={`app-header${!workspaceMode ? ' has-department' : ''}`}>
      <div className="header-left">
        <button onClick={() => navigate(workspaceMode ? '/analysis' : '/dashboard')} className="logo-button" aria-label="ДНК Эксперт — на главную">
          <UiIcon name="dna" className="brand-mark" />
          <span className="logo-text">ДНК Эксперт</span>
        </button>
        <button ref={navigationToggle} className="navigation-toggle" aria-label="Разделы сайта" aria-expanded={showNavigation}
          aria-controls="main-navigation" onClick={() => { setMenu(null); setShowNavigation(!showNavigation); }}>
          <UiIcon name={showNavigation ? 'close' : 'menu'} /><span>Разделы</span>
        </button>
      </div>
      <nav ref={navigation} id="main-navigation" aria-label="Основные разделы" className={`header-nav${showNavigation ? ' is-open' : ''}`}>
        {mainItems.map(item => link(item))}
        {(admin || system) && dropdown('system', 'Система', 'shield', adminSystemMenu.filter(item => admin || item.path.startsWith('/admin/')))}
        {isGenetic && dropdown('settings', 'Настройки', 'settings', settings)}
      </nav>

      <div className="header-right">
        {!workspaceMode && <DepartmentSwitcher />}
        <PageHelp path={window.location.pathname} workspaceMode={workspaceMode} />
        <ThemeSwitcher />

        <div className="user-menu" ref={menu === 'user' ? openMenu : null}>
          <button
            onClick={() => setMenu(menu === 'user' ? null : 'user')}
            className="user-button"
            aria-label={`Меню пользователя ${displayName}`}
            aria-expanded={menu === 'user'}
            aria-controls={menu === 'user' ? 'user-menu' : undefined}
          >
            <div className="user-avatar">
              {displayName.charAt(0).toUpperCase()}
            </div>
            <span className="user-name" title={displayName}>{displayName}</span>
            <UiIcon name="chevron" className="dropdown-arrow" />
          </button>

          {menu === 'user' && (
            <div className="dropdown-menu user-dropdown" id="user-menu">
              <div className="user-info">
                <div className="user-info-name">{displayName}</div>
                <div className="user-info-role">
                  {admin || system
                    ? 'Администратор'
                    : user?.role === 'department_head'
                      ? 'Руководитель'
                      : 'Эксперт'}
                </div>
              </div>
              <div className="dropdown-divider"></div>
              <button
                onClick={() => {
                  setMenu(null);
                  onLogout();
                }}
                className="dropdown-item logout-item"
              >
                <UiIcon name="logout" className="nav-icon" />
                <span>Выйти</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

export default Header;
