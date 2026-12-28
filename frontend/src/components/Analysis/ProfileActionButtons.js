import React from 'react';
import UiIcon from '../Common/UiIcon';

/**
 * Кнопка деактивации профиля (стиль как у ThemeSwitcher)
 */
export const DeactivateButton = ({ profile, onToggle, disabled }) => {
  const isActive = profile?.is_active !== false;
  const label = isActive ? 'Деактивировать профиль' : 'Активировать профиль';

  const handleClick = (e) => {
    e.stopPropagation(); // Не выбирать строку при клике

    if (disabled) return;

    // Проверка наличия ID профиля
    if (!profile || !profile.id) {
      alert('Ошибка: ID профиля не найден. Возможно, это временный профиль из результатов поиска.');
      return;
    }

    // Вызываем callback для открытия модального окна
    if (onToggle) {
      onToggle(profile, isActive);
    }
  };

  return (
    <button
      type="button"
      className={`profile-action-btn btn btn-secondary btn-analysis-icon deactivate-btn${isActive ? '' : ' inactive'}`}
      onClick={handleClick}
      disabled={disabled}
      title={label}
      aria-label={label}
    >
      <UiIcon name={isActive ? 'block' : 'check'} />
    </button>
  );
};

/**
 * Иконка комментария
 */
export const CommentIcon = ({ profile, onClick, disabled }) => {
  const hasComment = !!profile?.expert_comment;
  const label = hasComment ? 'Редактировать комментарий' : 'Добавить комментарий';

  const handleClick = (e) => {
    e.stopPropagation(); // Не выбирать строку при клике
    if (!disabled) {
      onClick && onClick(profile);
    }
  };

  return (
    <button
      type="button"
      className={`profile-action-btn btn btn-secondary btn-analysis-icon comment-btn ${hasComment ? 'has-comment' : ''}`}
      onClick={handleClick}
      disabled={disabled}
      title={label}
      aria-label={label}
    >
      <UiIcon name={hasComment ? 'commentFilled' : 'comment'} />
    </button>
  );
};

/**
 * Контейнер для кнопок действий
 */
const ProfileActionButtons = ({ profile, onToggleActive, onOpenComment, onDeactivate, onComment, disabled }) => {
  // Поддерживаем оба варианта названий для обратной совместимости
  const handleToggle = onToggleActive || onDeactivate;
  const handleComment = onOpenComment || onComment;

  return (
    <div className="profile-actions" onClick={(e) => e.stopPropagation()}>
      <DeactivateButton
        profile={profile}
        onToggle={handleToggle}
        disabled={disabled}
      />
      <CommentIcon
        profile={profile}
        onClick={handleComment}
        disabled={disabled}
      />
    </div>
  );
};

export default ProfileActionButtons;
