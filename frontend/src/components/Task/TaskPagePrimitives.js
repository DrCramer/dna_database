import React from 'react';
import UiIcon from '../Common/UiIcon';

export const TaskStatusBadge = ({ status }) => {
  const statusConfig = {
    assigned: { label: 'Назначена', className: 'status-assigned' },
    pending: { label: 'Ожидает', className: 'status-pending' },
    in_progress: { label: 'В работе', className: 'status-in-progress' },
    completed: { label: 'Завершена', className: 'status-completed' },
    cancelled: { label: 'Отменена', className: 'status-cancelled' },
    approved: { label: 'Подтверждена', className: 'status-approved' }
  };

  const config = statusConfig[status] || { label: status, className: 'status-pending' };

  return <span className={`task-badge ${config.className}`}>{config.label}</span>;
};

export const TaskPriorityBadge = ({ priority }) => {
  const priorityConfig = {
    low: { label: 'Низкий', className: 'priority-low' },
    medium: { label: 'Средний', className: 'priority-medium' },
    high: { label: 'Высокий', className: 'priority-high' },
    urgent: { label: 'Срочный', className: 'priority-urgent' }
  };

  const config = priorityConfig[priority] || { label: priority, className: 'priority-medium' };

  return <span className={`task-badge priority ${config.className}`}>{config.label}</span>;
};

export const TaskSortableHeader = ({
  field,
  currentField,
  currentDirection,
  onSort,
  children
}) => (
  <th
    scope="col"
    className="task-sort-header"
    aria-sort={currentField === field ? (currentDirection === 'asc' ? 'ascending' : 'descending') : undefined}
  >
    <button
      type="button"
      className="task-sort-header__inner"
      onClick={() => onSort(field)}
      title={`Сортировать по столбцу «${children}»`}
    >
      {children}
      <UiIcon name="chevron" />
    </button>
  </th>
);

const filters = [
  { value: 'all', label: 'Все' },
  { value: 'assigned', label: 'Назначены' },
  { value: 'in_progress', label: 'В работе' },
  { value: 'completed', label: 'Завершены' },
  { value: 'approved', label: 'Подтверждены' },
  { value: 'cancelled', label: 'Отменены' }
];

export const TaskFilterBar = ({ filterStatus, onChange, stats }) => (
  <div className="task-filter-actions" role="group" aria-label="Фильтр по статусу">
    {filters.map(({ value, label }) => (
      <button
        key={value}
        type="button"
        aria-pressed={filterStatus === value}
        onClick={() => onChange(value)}
        className={`btn btn-secondary btn-sm${filterStatus === value ? ' is-active' : ''}`}
      >
        {label}
        {stats && <span className="task-filter-count">{stats[value === 'all' ? 'total' : value] ?? 0}</span>}
      </button>
    ))}
  </div>
);

export const TaskListState = ({ loading, isEmpty }) => {
  if (!loading && !isEmpty) return null;
  return (
    <div className="task-state" role="status">
      {loading ? <span className="loading-spinner" aria-hidden="true" /> : <UiIcon name="archive" />}
      <span>{loading ? 'Загрузка задач…' : 'Задач не найдено'}</span>
    </div>
  );
};
