import React from 'react';
import { formatDateOnlyRu } from '../../../../src/utils/dateFormatter';
import { getUserDisplayName } from '../../../../src/utils/userDisplayName';
import PageHeader from '../Layout/PageHeader';
import UiIcon from '../Common/UiIcon';

const DashboardView = ({
  user,
  numberLabel,
  loading,
  error,
  showAnalystTaskSelector,
  loadingTasks,
  activeTasks,
  selectedActiveTask,
  handleTaskSelect,
  pluralizeProfiles,
  stats,
  onNavigate,
  analystNeedsTask,
  taskSelectionTitle,
  handleTasksNavigation,
  unreadCount,
  isAnalyst,
  isManager,
  isAdmin
}) => {
  const overview = showAnalystTaskSelector
    ? [
        ['Профили в текущей задаче', stats.taskProfiles],
        ['Загружено за 30 дней', stats.uploaded30Days],
        ['Активные задачи', stats.activeTasks]
      ]
    : [
        ['Всего ДНК-профилей', stats.totalProfiles],
        ['Профили сотрудников', stats.staffProfiles],
        ['Пользователи', stats.totalUsers]
      ];
  const actions = [];
  if (isAnalyst) {
    actions.push(
      { icon: 'archive', label: 'Мои задачи', onClick: handleTasksNavigation, count: unreadCount },
      { icon: 'upload', label: 'Загрузка профилей', route: '/upload', needsTask: true },
      { icon: 'dna', label: 'Анализ генотипов', route: '/analysis', needsTask: true },
      { icon: 'calculator', label: 'Байесовский анализ', route: '/bayesian', needsTask: true }
    );
  }
  if (isManager) {
    actions.push(
      { icon: 'plus', label: 'Создать задачу', route: '/tasks/create' },
      { icon: 'chart', label: 'Аналитика', route: '/admin-dashboard' },
      { icon: 'layers', label: 'Профили', route: '/profiles' },
      { icon: 'users', label: 'Пользователи', route: '/users' },
      { icon: 'building', label: 'Отделы', route: '/departments' },
      { icon: 'users', label: 'Экспертные группы', route: '/expert-groups' }
    );
  }
  if (isAdmin) {
    actions.push(
      { icon: 'building', label: 'Организации', route: '/organizations' },
      { icon: 'users', label: 'Профили сотрудников', route: '/staff-profiles' }
    );
  }

  return (
    <div className="dashboard-legacy-shell">
      <PageHeader title={<><UiIcon name="home" />Главная</>} description={`Добро пожаловать, ${getUserDisplayName(user)}!`} />

      {error && <div role="alert" className="alert alert-error">{error}</div>}

      {showAnalystTaskSelector && (
        <section className="dashboard-legacy-panel" aria-labelledby="active-task-heading">
          <h2 id="active-task-heading">Активная задача</h2>
          {loadingTasks ? (
            <p role="status">Загрузка задач…</p>
          ) : activeTasks.length === 0 ? (
            <div className="dashboard-legacy-task-row">
              <p>Нет активных задач. Выберите назначенную задачу и возьмите её в работу.</p>
              <button type="button" className="btn btn-primary" onClick={handleTasksNavigation}>Мои задачи</button>
            </div>
          ) : (
            <>
              <select
                aria-labelledby="active-task-heading"
                value={selectedActiveTask?.id || ''}
                onChange={(e) => handleTaskSelect(e.target.value)}
                className="form-select"
              >
                <option value="">Выберите задачу из списка ({activeTasks.length})</option>
                {activeTasks.map((task) => (
                  <option key={task.id} value={task.id}>
                    {task.title} — {numberLabel} {task.internal_number_start || 'не указан'} ({task.profile_count || 0} {pluralizeProfiles(task.profile_count || 0)})
                  </option>
                ))}
              </select>
              {selectedActiveTask && (
                <div className="dashboard-legacy-task-row">
                  <span>{numberLabel} <strong>{selectedActiveTask.internal_number_start || 'не указан'}</strong></span>
                  <span>Создана {formatDateOnlyRu(selectedActiveTask.created_at)}</span>
                  {selectedActiveTask.priority === 'urgent' && <strong className="is-urgent">Срочный приоритет</strong>}
                  {selectedActiveTask.priority === 'high' && <strong className="is-high">Высокий приоритет</strong>}
                </div>
              )}
            </>
          )}
        </section>
      )}

      <dl className="dashboard-legacy-stats" aria-label="Сводка" aria-busy={loading}>
        {overview.map(([label, count]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{loading ? '…' : error ? '—' : (count ?? 0).toLocaleString('ru-RU')}</dd>
          </div>
        ))}
      </dl>

      {actions.length > 0 && (
        <section className="dashboard-legacy-actions" aria-labelledby="quick-actions-heading">
          <h2 id="quick-actions-heading">Быстрые действия</h2>
          <div className="dashboard-legacy-links">
            {actions.map(({ icon, label, route, onClick, count, needsTask }) => {
              const blocked = needsTask && analystNeedsTask;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={onClick || (() => onNavigate(route))}
                  disabled={blocked}
                  title={blocked ? taskSelectionTitle : undefined}
                >
                  <UiIcon name={icon} />
                  <span>{label}</span>
                  {count > 0 && <strong aria-label={`Непрочитанных уведомлений: ${count}`}>{count > 99 ? '99+' : count}</strong>}
                  {blocked ? (
                    <small>Выберите задачу</small>
                  ) : <UiIcon name="right" />}
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};

export default DashboardView;
