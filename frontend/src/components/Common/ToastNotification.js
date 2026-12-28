import { formatDateOnlyRu, formatDateRu, formatTimeRu } from '../../../../src/utils/dateFormatter';
import React from 'react';
import UiIcon from './UiIcon';

/**
 * Toast уведомление - всплывающее окно в углу экрана
 * @param {Object} notification - Объект уведомления
 * @param {Function} onClose - Callback при закрытии
 */
const ToastNotification = ({ notification, onClose }) => {
  if (!notification) return null;

  const formatTime = timestamp => formatDateOnlyRu(timestamp) === formatDateOnlyRu(new Date())
    ? formatTimeRu(timestamp) : formatDateRu(timestamp);

  // Определить иконку и цвет по типу уведомления
  const getNotificationStyle = (type) => {
    switch (type) {
      case 'new_task':
        return { icon: 'file', tone: 'info', title: 'Новая задача' };
      case 'task_assigned':
        return { icon: 'users', tone: 'success', title: 'Задача назначена' };
      case 'status_changed':
        return { icon: 'settings', tone: 'warning', title: 'Статус изменён' };
      case 'task_cancelled':
        return { icon: 'block', tone: 'danger', title: 'Задача отменена' };
      case 'task_approved':
        return { icon: 'check', tone: 'success', title: 'Задача подтверждена' };
      default:
        return { icon: 'book', tone: 'neutral', title: 'Уведомление' };
    }
  };

  const style = getNotificationStyle(notification.type);

  return (
    <div className="toast-notification">
      <div className={`toast-icon tone-${style.tone}`}>
        <UiIcon name={style.icon} />
      </div>
      <div className="toast-content" role="status">
        <div className="toast-title">{style.title}</div>
        <div className="toast-message">{notification.message}</div>
        {notification.userName && (
          <div className="toast-user-name">{notification.userName}</div>
        )}
        {notification.taskTitle && (
          <div className="toast-task-title">«{notification.taskTitle}»</div>
        )}
        {notification.priority && (
          <div className={`toast-priority priority-${notification.priority}`}>
            {notification.priority === 'urgent' ? 'Срочно' :
             notification.priority === 'high' ? 'Высокий' :
             notification.priority === 'normal' ? 'Обычный' : 'Низкий'}
          </div>
        )}
        {notification.timestamp && (
          <div className="toast-timestamp">{formatTime(notification.timestamp)}</div>
        )}
      </div>
      <button type="button" className="toast-close" onClick={onClose} aria-label="Закрыть уведомление">
        <UiIcon name="close" />
      </button>
    </div>
  );
};

export default ToastNotification;
