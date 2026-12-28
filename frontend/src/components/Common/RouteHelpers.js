import React from 'react';
import PageHeader from '../Layout/PageHeader';
import UiIcon from './UiIcon';

export const AccessDeniedState = ({ message, onNavigate }) => (
  <div className="access-denied-state">
    <h2>Доступ запрещён</h2>
    <p>{message}</p>
    <button
      onClick={() => onNavigate('/dashboard')}
      className="btn btn-secondary"
    >
      На главную
    </button>
  </div>
);

const FeaturePage = ({ title, description, actions, onNavigate }) => (
  <div className="legacy-page-shell">
    <PageHeader title={title} actions={
      <button type="button" className="btn btn-secondary" onClick={() => onNavigate('/dashboard')}>На главную</button>
    } />
    <div className="legacy-page-card">
      <p>{description}</p>
      <div className="legacy-page-button-row">
        {actions.map(({ label, path, icon }, index) => (
          <button key={path} type="button" className={index === 0 ? 'btn btn-primary' : 'btn btn-secondary'}
            onClick={() => onNavigate(path)}>
            <UiIcon name={icon} />{label}
          </button>
        ))}
      </div>
    </div>
  </div>
);

export const ProfilesFeaturePage = ({ onNavigate }) => (
  <FeaturePage
    title="Профили"
    description="Откройте таблицу генотипов для сравнения профилей или загрузите новые образцы."
    onNavigate={onNavigate}
    actions={[
      { label: 'Открыть генотипы', path: '/analysis', icon: 'grid' },
      { label: 'Загрузить профили', path: '/upload', icon: 'upload' },
      { label: 'Байесовский анализ', path: '/bayesian', icon: 'chart' }
    ]}
  />
);

export const ExpertGroupsFeaturePage = ({ onNavigate }) => (
  <FeaturePage
    title="Экспертные группы"
    description="Редактирование групп пока недоступно. Чтобы изменить доступ сотрудника к отделам, откройте его учётную запись в разделе «Пользователи»."
    onNavigate={onNavigate}
    actions={[
      { label: 'Пользователи', path: '/users', icon: 'users' },
      { label: 'Отделы', path: '/departments', icon: 'building' }
    ]}
  />
);
