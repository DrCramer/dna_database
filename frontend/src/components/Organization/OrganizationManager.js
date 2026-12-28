import ManagementDialog from '../Admin/ManagementDialog';
import { formatDateOnlyRu } from '../../../../src/utils/dateFormatter';
import UiIcon from '../Common/UiIcon';
import React, { useState, useEffect } from 'react';

const OrganizationManager = ({ hasRole, onNavigate }) => {
  const [organizations, setOrganizations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newOrganization, setNewOrganization] = useState({
    name: '',
    description: '',
    settings: {}
  });
  const [isCreating, setIsCreating] = useState(false);
  const [editingOrg, setEditingOrg] = useState(null);

  useEffect(() => {
    if (hasRole('admin')) {
      loadOrganizations();
    }
  }, [hasRole]);

  const loadOrganizations = async () => {
    try {
      setLoading(true);
      setError(null);
      const token = localStorage.getItem('token');
      const response = await fetch('/api/organizations', {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) {
        throw new Error('Не удалось загрузить организации');
      }

      const data = await response.json();
      // Handle both response formats
      const orgsArray = data.data?.organizations || data.data || data;
      setOrganizations(Array.isArray(orgsArray) ? orgsArray : []);
    } catch (err) {
      setError('Не удалось загрузить организации: ' + err.message);
      console.error('Error loading organizations:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateOrganization = async (e) => {
    e.preventDefault();

    if (!newOrganization.name) {
      setError('Введите название организации.');
      return;
    }

    setIsCreating(true);
    try {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/organizations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(newOrganization)
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Не удалось создать организацию');
      }

      setNewOrganization({ name: '', description: '', settings: {} });
      setShowCreateForm(false);
      setError(null);
      await loadOrganizations();
    } catch (err) {
      setError(err.message);
    } finally {
      setIsCreating(false);
    }
  };

  const handleUpdateOrganization = async (orgId, updates) => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`/api/organizations/${orgId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(updates)
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Не удалось обновить организацию');
      }

      setEditingOrg(null);
      setError(null);
      await loadOrganizations();
    } catch (err) {
      setError('Не удалось обновить организацию: ' + err.message);
      console.error('Error updating organization:', err);
    }
  };

  const handleDeactivateOrganization = async (orgId) => {
    if (!window.confirm('Вы уверены, что хотите деактивировать эту организацию? Это повлияет на все отделы и пользователей в ней.')) {
      return;
    }

    // Backend uses DELETE method, not PUT with /deactivate
    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`/api/organizations/${orgId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Не удалось деактивировать организацию');
      }

      await loadOrganizations();
    } catch (err) {
      setError('Не удалось деактивировать организацию: ' + err.message);
      console.error('Error deactivating organization:', err);
    }
  };

  if (!hasRole('admin')) {
    return (
      <div className="alert alert-error access-denied-state" role="alert">
        <h3>Доступ запрещён</h3>
        <p>Вам нужны права Системного Администратора для управления организациями.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="organization-loading" role="status">
        <p>Загрузка организаций…</p>
      </div>
    );
  }

  return (
    <div className="organizations-page">
      <div className="page-header">
        <div className="page-title-section">
          <h1 className="page-title">
            <UiIcon name="building" />
            <span>Управление организациями</span>
          </h1>
          <p className="page-subtitle">Названия, отделы и статус организаций.</p>
        </div>

        <div className="header-actions">
          <button
            onClick={() => setShowCreateForm(!showCreateForm)}
            className="create-organization-btn btn btn-primary"
          >
            <UiIcon name="plus" />
            <span>Создать организацию</span>
          </button>
          {onNavigate && (
            <button
              onClick={() => onNavigate('/dashboard')}
              className="nav-button btn btn-secondary"
            >
              На главную
            </button>
          )}
        </div>
      </div>

      {error && !showCreateForm && (
        <div className="alert alert-error organization-alert" role="alert">
          {error}
        </div>
      )}

      {showCreateForm && (
        <ManagementDialog title="Создать организацию" busy={isCreating} onClose={() => setShowCreateForm(false)}>
            {error && <div className="alert alert-error" role="alert">{error}</div>}
            <form onSubmit={handleCreateOrganization}>
              <div className="form-section">
                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label required" htmlFor="org-create-name">Название организации</label>
                    <input id="org-create-name"
                      type="text"
                      value={newOrganization.name}
                      onChange={(e) => setNewOrganization({ ...newOrganization, name: e.target.value })}
                      required
                      disabled={isCreating}
                      className="form-input"
                      placeholder="Введите название"
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="org-create-description">Описание</label>
                    <input id="org-create-description"
                      type="text"
                      value={newOrganization.description}
                      onChange={(e) => setNewOrganization({ ...newOrganization, description: e.target.value })}
                      disabled={isCreating}
                      className="form-input"
                      placeholder="Введите описание"
                    />
                  </div>
                </div>
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  disabled={isCreating}
                  className="btn btn-secondary"
                >
                  <span>Отмена</span>
                </button>
                <button
                  type="submit"
                  disabled={isCreating}
                  className="btn btn-primary"
                >
                  <span>{isCreating ? 'Создание…' : 'Создать организацию'}</span>
                </button>
              </div>
            </form>
        </ManagementDialog>
      )}

      <div className="organization-table-shell table-container">
        <table className="table table-striped">
          <thead>
            <tr>
              <th>Название</th>
              <th>Описание</th>
              <th>Отделов</th>
              <th>Создано</th>
              <th>Статус</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            {organizations.map((org) => (
              <tr key={org.id}>
                <td>
                  <div className="org-name-cell">
                    {editingOrg === org.id ? (
                      <input
                        type="text"
                        defaultValue={org.name} autoFocus aria-label="Название организации"
                        onBlur={(e) => handleUpdateOrganization(org.id, { name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur();
                        }}
                        className="inline-edit-input form-input"
                      />
                    ) : (
                      <button type="button"
                        onClick={() => setEditingOrg(org.id)}
                        className="editable-text"
                        title="Нажмите для редактирования"
                      >
                        {org.name}
                      </button>
                    )}
                  </div>
                </td>
                <td>
                  <div className="org-description">{org.description || '-'}</div>
                </td>
                <td>
                  <span className="dept-count">
                    <UiIcon name="building" />
                    <span>{parseInt(org.department_count) || 0}</span>
                  </span>
                </td>
                <td>
                  <span className="last-login">
                    {formatDateOnlyRu(org.created_at)}
                  </span>
                </td>
                <td>
                  <span className={`org-status-badge ${org.is_active ? 'org-status-active' : 'org-status-inactive'}`}>
                    {org.is_active ? 'Активна' : 'Неактивна'}
                  </span>
                </td>
                <td>
                  <div className="organization-actions">
                    <button
                      className="organization-action-btn organization-action-edit btn btn-secondary btn-icon btn-sm"
                      title="Редактировать" aria-label={'Редактировать · ' + org.name}
                      onClick={() => setEditingOrg(org.id)}
                    >
                      <UiIcon name="edit" />
                    </button>
                    {org.is_active && (
                      <button
                        className="organization-action-btn organization-action-delete btn btn-secondary btn-icon btn-sm btn-outline-danger"
                        title="Деактивировать" aria-label={'Деактивировать · ' + org.name}
                        onClick={() => handleDeactivateOrganization(org.id)}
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
      </div>

      {organizations.length === 0 && (
        <div className="organization-empty-state">
          Организации не найдены. Создайте первую организацию для начала работы.
        </div>
      )}
    </div>
  );
};

export default OrganizationManager;
