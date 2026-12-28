import ManagementDialog from './ManagementDialog';
import { formatDateRu } from '../../../../src/utils/dateFormatter';
import UiIcon from '../Common/UiIcon';
import UserForm from './UserForm';
import UserSearchSettingsDialog from './UserSearchSettingsDialog';
import { getUserDisplayName } from '../../../../src/utils/userDisplayName';
import { WORKSPACE_WRITE_ROLES } from '../../../../src/utils/objectTypes';
import React, { useState, useEffect } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { getProfileUploadPermissions } from '../../../../src/utils/profileUploadPermissions';

const UserManagement = ({ onBack }) => {
  const { hasRole, user: currentUser, refreshUser, workspaceMode } = useAuth();
  const canManageUploadPermissions = hasRole('admin');
  const canManageSearch = workspaceMode && ['admin', 'system_administrator'].includes(currentUser?.role);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [showUserDetails, setShowUserDetails] = useState(null);
  const [searchSettingsUser, setSearchSettingsUser] = useState(null);
  const [organizations, setOrganizations] = useState([]);
  const [departments, setDepartments] = useState([]);

  const usersPerPage = 10;

  // Роли пользователей
  const roles = [
    { value: 'admin', label: 'Администратор', description: 'Абсолютно полный контроль над системой' },
    { value: 'department_head', label: 'Руководитель', description: 'Управление пользователями, отделами, задачами, анализ' },
    { value: 'user_analyst', label: 'Эксперт', description: 'Загрузка профилей, байесовский анализ, просмотр задач' }
  ];

  // Загрузка пользователей
  const fetchUsers = async () => {
    try {
      setLoading(true);
      setError(null);
      const token = localStorage.getItem('token');

      const params = new URLSearchParams({
        page: currentPage,
        limit: usersPerPage,
        ...(searchTerm && { search: searchTerm }),
        ...(roleFilter && { role: roleFilter })
      });

      const response = await fetch(`/api/users?${params}`, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        throw new Error('Ошибка загрузки пользователей');
      }

      const data = await response.json();
      setUsers(data.data.users || []);
      setTotalPages(data.data.pagination?.pages || 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Загрузка организаций и департаментов
  const fetchOrganizationsAndDepartments = async () => {
    try {
      const token = localStorage.getItem('token');

      const [orgsResponse, deptsResponse] = await Promise.all([
        fetch('/api/organizations?page=1&limit=1000', {
          headers: { 'Authorization': `Bearer ${token}` }
        }),
        fetch('/api/organizations/departments', {
          headers: { 'Authorization': `Bearer ${token}` }
        })
      ]);

      if (orgsResponse.ok) {
        const orgsData = await orgsResponse.json();
        const orgs = orgsData.data?.organizations || orgsData.data || [];
        setOrganizations(Array.isArray(orgs) ? orgs : []);
      } else {
        console.error('Не удалось загрузить организации:', orgsResponse.status);
        setOrganizations([]);
      }

      if (deptsResponse.ok) {
        const deptsData = await deptsResponse.json();
        const depts = deptsData.data || [];
        setDepartments(Array.isArray(depts) ? depts : []);
      } else {
        console.error('Не удалось загрузить отделы:', deptsResponse.status);
        setDepartments([]);
      }
    } catch (err) {
      console.error('Не удалось загрузить организации и отделы:', err);
      setOrganizations([]);
      setDepartments([]);
    }
  };

  useEffect(() => {
    fetchUsers();
    fetchOrganizationsAndDepartments();
  }, [currentPage, searchTerm, roleFilter]);

  async function saveUser(url, method, userData) {
    const response = await fetch(url, { method, headers: { Authorization: `Bearer ${localStorage.getItem('token')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(userData) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Не удалось сохранить пользователя.');
    return data;
  }
  const handleCreateUser = async userData => {
    await saveUser('/api/auth/register-with-department', 'POST', userData);
    setShowCreateForm(false);
    setNotice('Пользователь создан.');
    await fetchUsers();
  };
  const handleUpdateUser = async (userId, userData) => {
    await saveUser(`/api/users/${userId}`, 'PUT', userData);
    setEditingUser(null);
    setNotice('Изменения сохранены.');
    if (userId === currentUser?.id) await refreshUser().catch(() => {});
    await fetchUsers();
  };

  // Деактивация пользователя
  const handleDeactivateUser = async (userId) => {
    if (!confirm('Вы уверены, что хотите деактивировать этого пользователя?')) {
      return;
    }

    try {
      const token = localStorage.getItem('token');

      if (!token) {
        alert('Ошибка: токен авторизации не найден. Пожалуйста, войдите в систему заново.');
        return;
      }

      const response = await fetch(`/api/users/${userId}/deactivate`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        console.error('Ошибка деактивации:', errorData);
        throw new Error(errorData.message || `Ошибка ${response.status}: ${response.statusText}`);
      }

      await response.json();

      fetchUsers();
      alert('Пользователь деактивирован');
    } catch (err) {
      console.error('Ошибка деактивации пользователя:', err);
      alert(`Ошибка: ${err.message}`);
    }
  };

  // Сброс пароля
  const handleResetPassword = async (userId) => {
    if (!confirm('Вы уверены, что хотите сбросить пароль этого пользователя?')) {
      return;
    }

    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`/api/users/${userId}/reset-password`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        throw new Error('Ошибка сброса пароля');
      }

      const data = await response.json();
      alert(`Пароль сброшен. Новый пароль: ${data.data.temporaryPassword}`);
    } catch (err) {
      alert(`Ошибка: ${err.message}`);
    }
  };

  // Детали пользователя
  const UserDetails = ({ user, onClose }) => {
    const [sessions, setSessions] = useState([]);

    useEffect(() => {
      // Загрузка сессий пользователя
      const fetchUserSessions = async () => {
        try {
          const token = localStorage.getItem('token');
          const response = await fetch(`/api/users/${user.id}/sessions`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });
          if (response.ok) {
            const data = await response.json();
            setSessions(Array.isArray(data.data) ? data.data : []);
          } else {
            console.error('Ошибка загрузки сессий:', response.status);
            setSessions([]);
          }
        } catch (err) {
          console.error('Ошибка загрузки сессий:', err);
          setSessions([]);
        }
      };

      fetchUserSessions();
    }, [user.id]);

    return (
      <ManagementDialog title="Данные пользователя" onClose={onClose}>
          <div className="user-details-section">
            <h4>Основная информация</h4>
            <p><strong>Фамилия И.О.:</strong> {getUserDisplayName(user)}</p>
            <p><strong>Логин:</strong> {user.username}</p>
            <p><strong>Почта:</strong> {user.email || 'Не указана'}</p>
            <p><strong>Роль:</strong> {roles.find(r => r.value === user.role)?.label || user.role}</p>
            <p><strong>Статус:</strong> {user.is_active ? 'Активен' : 'Неактивен'}</p>
            <p><strong>Загрузка в задачу:</strong> {getProfileUploadPermissions(user).can_upload_with_task ? 'Разрешена' : 'Запрещена'}</p>
            <p><strong>Загрузка без задачи:</strong> {getProfileUploadPermissions(user).can_upload_without_task ? 'Разрешена' : 'Запрещена'}</p>
            <p><strong>Подтверждение мастер-массива:</strong> {user.can_approve_master ? 'Разрешено' : 'Запрещено'}</p>
            <p><strong>Дата создания:</strong> {formatDateRu(user.created_at)}</p>
            <p><strong>Последний вход:</strong> {user.last_login ? formatDateRu(user.last_login) : 'Никогда'}</p>
          </div>

          <div className="user-details-section">
            <h4>Активные сессии ({sessions.length})</h4>
            {sessions.length > 0 ? (
              <div className="user-sessions-list">
                {sessions.map(session => (
                  <div key={session.id} className="user-session-item">
                    <p>
                      <strong>IP:</strong> {session.ip_address}
                    </p>
                    <p>
                      <strong>Браузер:</strong> {session.user_agent}
                    </p>
                    <p>
                      <strong>Создана:</strong> {formatDateRu(session.created_at)}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="user-details-empty">Нет активных сессий</p>
            )}
          </div>
      </ManagementDialog>
    );
  };

  if (loading) {
    return (
      <div className="organization-loading" role="status">
        <p>Загрузка пользователей…</p>
      </div>
    );
  }

  return (
    <div className="user-management departments-page">
      <div className="page-header user-management-header">
        <div className="page-title-section">
          <h1 className="page-title">
            <UiIcon name="users" />
            <span>Управление пользователями</span>
          </h1>
          <p className="page-subtitle user-management-subtitle">Создание учетных записей, назначение ролей и контроль доступа по организации.</p>
        </div>
        <div className="departments-controls user-management-header-actions header-actions">
          <button
            onClick={onBack}
            className="nav-button btn btn-secondary"
          >
            На главную
          </button>
        </div>
      </div>

      {/* Панель управления */}
      <div className="user-management-controls">
        <form className="user-lookup" role="search" onSubmit={event => {
          event.preventDefault();
          setCurrentPage(1);
          setSearchTerm(event.currentTarget.elements.query.value.trim());
        }}>
          <input type="search" className="form-input" maxLength={200} name="query" defaultValue={searchTerm} placeholder="Фамилия, логин или почта" aria-label="Поиск пользователей" />
          <button className="btn btn-secondary btn-icon" type="submit" aria-label="Найти пользователя" title="Найти пользователя"><UiIcon name="search" /></button>
          {searchTerm && <button className="btn btn-ghost btn-icon" type="button" aria-label="Сбросить поиск" title="Сбросить поиск" onClick={() => { setCurrentPage(1); setSearchTerm(''); }}><UiIcon name="close" /></button>}
        </form>
        <div className="user-management-filters" role="group" aria-label="Фильтр по роли">
          <button
            className={`role-filter btn btn-secondary ${!roleFilter ? 'active' : ''}`}
            aria-pressed={!roleFilter}
            onClick={() => { setRoleFilter(''); setCurrentPage(1); }}
          >
            Все роли
          </button>
          {roles.map(role => (
            <button
              key={role.value}
              className={`role-filter btn btn-secondary ${roleFilter === role.value ? 'active' : ''}`}
              aria-pressed={roleFilter === role.value}
              onClick={() => { setRoleFilter(role.value); setCurrentPage(1); }}
            >
              {role.label}
            </button>
          ))}
        </div>

        <button
          onClick={() => setShowCreateForm(true)}
          className="create-department-btn create-user-btn btn btn-primary"
        >
          <UiIcon name="plus" />
          <span>Создать пользователя</span>
        </button>
      </div>

      {/* Ошибка */}
      {notice && <div className="user-save-notice" role="status">{notice}</div>}
      {error && (
        <div className="alert alert-error organization-alert" role="alert">
          {error}
        </div>
      )}

      {/* Таблица пользователей */}
      <div className="user-management-table organization-table-shell table-container">
        <table className="table table-striped">
          <thead>
            <tr>
              <th>Пользователь</th>
              <th>Роль</th>
              <th>Отделы</th>
              <th>Статус</th>
              <th>Последний вход</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            {users.map(user => (
              <tr key={user.id}>
                <td>
                  <div>
                    <strong>{getUserDisplayName(user)}</strong>
                    <div className="user-email">Логин: {user.username}</div>
                    {user.email && <div className="user-email">{user.email}</div>}
                  </div>
                </td>
                <td>
                  <span className={`user-role-badge org-badge ${
                    user.role === 'admin' ? 'role-admin' :
                    user.role === 'department_head' ? 'role-manager' :
                    'role-expert'
                  }`}>
                    {roles.find(r => r.value === user.role)?.label || user.role}
                  </span>
                </td>
                <td>
                  <span className="user-departments-cell">
                    {user.department_names || user.department_name || '—'}
                  </span>
                </td>
                <td>
                  <span className={`user-status-badge ${user.is_active ? 'user-status-active' : 'user-status-inactive'}`}>
                    {user.is_active ? 'Активен' : 'Неактивен'}
                  </span>
                </td>
                <td>
                  <span className="last-login">
                    {user.last_login ? formatDateRu(user.last_login) : 'Никогда'}
                  </span>
                </td>
                <td>
                  <div className="user-actions department-actions">
                    <button
                      onClick={() => setShowUserDetails(user)}
                      className="user-action-btn department-action-btn department-action-view user-action-view btn btn-secondary btn-icon btn-sm"
                      title="Просмотр" aria-label={'Просмотр · ' + getUserDisplayName(user)}
                    >
                      <UiIcon name="eye" />
                    </button>
                    <button
                      onClick={() => setEditingUser(user)}
                      className="user-action-btn department-action-btn department-action-edit user-action-edit btn btn-secondary btn-icon btn-sm"
                      title="Редактировать" aria-label={'Редактировать · ' + getUserDisplayName(user)}
                    >
                      <UiIcon name="edit" />
                    </button>
                    {canManageSearch && user.is_active && user.organization_id === currentUser.organization_id && WORKSPACE_WRITE_ROLES.includes(user.role) &&
                      <button
                        onClick={() => setSearchSettingsUser(user)}
                        className="user-action-btn department-action-btn department-action-settings btn btn-secondary btn-icon btn-sm"
                        title="Настройки поиска"
                        aria-label={'Настройки поиска · ' + getUserDisplayName(user)}
                      >
                        <UiIcon name="settings" />
                      </button>}
                    <button
                      onClick={() => handleResetPassword(user.id)}
                      className="user-action-btn department-action-btn department-action-settings user-action-reset btn btn-secondary btn-icon btn-sm"
                      title="Сбросить пароль" aria-label={'Сбросить пароль · ' + getUserDisplayName(user)}
                    >
                      <UiIcon name="key" />
                    </button>
                    {user.is_active && (
                      <button
                        onClick={() => handleDeactivateUser(user.id)}
                        className="user-action-btn department-action-btn department-action-delete user-action-deactivate btn btn-secondary btn-icon btn-sm btn-outline-danger"
                        title="Деактивировать" aria-label={'Деактивировать · ' + getUserDisplayName(user)}
                      >
                        <UiIcon name="block" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {users.length === 0 && (
          <div className="user-empty-state organization-empty-state">
            Пользователи не найдены
          </div>
        )}
      </div>

      {/* Пагинация */}
      {totalPages > 1 && (
        <div className="user-pagination">
          <button
            onClick={() => setCurrentPage(Math.max(1, currentPage - 1))}
            disabled={currentPage === 1}
            className="user-pagination-btn btn btn-secondary"
          >
            Назад
          </button>

          <span className="page-info">
            Страница {currentPage} из {totalPages}
          </span>

          <button
            onClick={() => setCurrentPage(Math.min(totalPages, currentPage + 1))}
            disabled={currentPage === totalPages}
            className="user-pagination-btn btn btn-secondary"
          >
            Далее
          </button>
        </div>
      )}

      {/* Модальные окна */}
      {showCreateForm && (
        <UserForm
          roles={roles} organizations={organizations} departments={departments} canManageUploadPermissions={canManageUploadPermissions}
          onSubmit={handleCreateUser}
          onCancel={() => setShowCreateForm(false)}
        />
      )}

      {editingUser && (
        <UserForm
          roles={roles} organizations={organizations} departments={departments} canManageUploadPermissions={canManageUploadPermissions}
          user={editingUser}
          onSubmit={(userData) => handleUpdateUser(editingUser.id, userData)}
          onCancel={() => setEditingUser(null)}
        />
      )}

      {showUserDetails && (
        <UserDetails
          user={showUserDetails}
          onClose={() => setShowUserDetails(null)}
        />
      )}
      {searchSettingsUser && <UserSearchSettingsDialog
        user={searchSettingsUser}
        onClose={() => setSearchSettingsUser(null)}
        onSaved={() => setNotice('Настройки поиска пользователя сохранены.')}
      />}
    </div>
  );
};

export default UserManagement;
