import ManagementDialog from '../Admin/ManagementDialog';
import { formatDateOnlyRu } from '../../../../src/utils/dateFormatter';
import UiIcon from '../Common/UiIcon';
import React, { useState, useEffect } from 'react';

const DepartmentManager = ({ hasRole = () => false, onNavigate }) => {
  const [departments, setDepartments] = useState([]);
  const [organizations, setOrganizations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newDepartment, setNewDepartment] = useState({
    name: '',
    description: '',
    organization_id: ''
  });
  const [isCreating, setIsCreating] = useState(false);
  const [editingDept, setEditingDept] = useState(null);

  useEffect(() => {
    if (hasRole('system_administrator') || hasRole('department_head')) {
      loadDepartments();
      loadOrganizations();
    }
  }, [hasRole]);

  const loadDepartments = async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await fetch('/api/organizations/departments', {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });

      if (!response.ok) {
        throw new Error('Не удалось загрузить отделы');
      }

      const data = await response.json();
      setDepartments(Array.isArray(data) ? data : data.data || []);
    } catch (err) {
      setError('Не удалось загрузить отделы: ' + err.message);
      console.error('Error loading departments:', err);
    } finally {
      setLoading(false);
    }
  };

  const loadOrganizations = async () => {
    try {
      const response = await fetch('/api/organizations', {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });

      if (!response.ok) {
        throw new Error('Не удалось загрузить организации');
      }

      const data = await response.json();
      const orgs = data.data?.organizations || data.data || data || [];
      setOrganizations(Array.isArray(orgs) ? orgs.filter(org => org.is_active) : []);
    } catch (err) {
      console.error('Error loading organizations:', err);
      setOrganizations([]);
    }
  };

  const handleCreateDepartment = async (e) => {
    e.preventDefault();

    if (!newDepartment.name || !newDepartment.organization_id) {
      setError('Введите название отдела и выберите организацию.');
      return;
    }

    setIsCreating(true);
    try {
      const response = await fetch(`/api/organizations/${newDepartment.organization_id}/departments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        },
        body: JSON.stringify({
          name: newDepartment.name,
          description: newDepartment.description
        })
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Не удалось создать отдел');
      }

      setNewDepartment({ name: '', description: '', organization_id: '' });
      setShowCreateForm(false);
      setError(null);
      await loadDepartments();
    } catch (err) {
      setError(err.message);
    } finally {
      setIsCreating(false);
    }
  };

  const handleUpdateDepartment = async (deptId, updates) => {
    try {
      const dept = departments.find(d => d.id === deptId);
      if (!dept) {
        throw new Error('Отдел не найден');
      }

      const response = await fetch(`/api/organizations/${dept.organization_id}/departments/${deptId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        },
        body: JSON.stringify(updates)
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Не удалось обновить отдел');
      }

      setEditingDept(null);
      setError(null);
      await loadDepartments();
    } catch (err) {
      setError('Не удалось обновить отдел: ' + err.message);
      console.error('Error updating department:', err);
    }
  };

  const handleDeactivateDepartment = async (deptId) => {
    if (!window.confirm('Вы уверены, что хотите деактивировать этот отдел? Это повлияет на всех пользователей и данные внутри него.')) {
      return;
    }

    try {
      const dept = departments.find(d => d.id === deptId);
      if (!dept) {
        throw new Error('Отдел не найден');
      }

      const response = await fetch(`/api/organizations/${dept.organization_id}/departments/${deptId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Не удалось деактивировать отдел');
      }

      setError(null);
      await loadDepartments();
    } catch (err) {
      setError('Не удалось деактивировать отдел: ' + err.message);
      console.error('Error deactivating department:', err);
    }
  };

  if (!hasRole('system_administrator') && !hasRole('department_head')) {
    return (
      <div className="alert alert-error access-denied-state" role="alert">
        <h3>Доступ запрещён</h3>
        <p>Для управления отделами нужны права системного администратора или руководителя подразделения.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="organization-loading" role="status">
        <p>Загрузка отделов…</p>
      </div>
    );
  }

  return (
    <div className="departments-page">
      <div className="page-header">
        <div className="page-title-section">
          <h1 className="page-title">
            <UiIcon name="building" />
            <span>Управление отделами</span>
          </h1>
          <p className="page-subtitle">Сотрудники и профили по отделам организации.</p>
        </div>

        <div className="departments-controls header-actions">
          {hasRole('system_administrator') && (
            <button
              onClick={() => setShowCreateForm(!showCreateForm)}
              className="create-department-btn btn btn-primary"
            >
              <UiIcon name="plus" />
              <span>Создать отдел</span>
            </button>
          )}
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

      {showCreateForm && hasRole('system_administrator') && (
        <ManagementDialog title="Создать отдел" busy={isCreating} onClose={() => setShowCreateForm(false)}>
            {error && <div className="alert alert-error" role="alert">{error}</div>}
            <form onSubmit={handleCreateDepartment}>
              <div className="form-section">
                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label required" htmlFor="dept-create-name">Название отдела</label>
                    <input id="dept-create-name"
                      type="text"
                      value={newDepartment.name}
                      onChange={(e) => setNewDepartment({ ...newDepartment, name: e.target.value })}
                      required
                      disabled={isCreating}
                      className="form-input"
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label required" htmlFor="dept-create-organization">Организация</label>
                    <div className="select-wrapper">
                      <select id="dept-create-organization"
                        value={newDepartment.organization_id}
                        onChange={(e) => setNewDepartment({ ...newDepartment, organization_id: e.target.value })}
                        required
                        disabled={isCreating}
                        className="form-select"
                      >
                        <option value="">Выберите организацию</option>
                        {organizations.map(org => (
                          <option key={org.id} value={org.id}>{org.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="dept-create-description">Описание</label>
                    <input id="dept-create-description"
                      type="text"
                      value={newDepartment.description}
                      onChange={(e) => setNewDepartment({ ...newDepartment, description: e.target.value })}
                      disabled={isCreating}
                      className="form-input"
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
                  <span>{isCreating ? 'Создание…' : 'Создать отдел'}</span>
                </button>
              </div>
            </form>
        </ManagementDialog>
      )}

      <div className="organization-table-shell departments-table-shell table-container">
        <table className="table table-striped">
          <thead>
            <tr>
              <th>Отдел</th>
              <th>Организация</th>
              <th>Пользователи</th>
              <th>Мастер-массив</th>
              <th>Создан</th>
              <th>Статус</th>
              {hasRole('system_administrator') && <th>Действия</th>}
            </tr>
          </thead>
          <tbody>
            {departments.map((dept) => (
              <tr key={dept.id}>
                <td>
                  {editingDept === dept.id ? (
                    <input
                      type="text"
                      defaultValue={dept.name} autoFocus aria-label="Название отдела"
                      onBlur={(e) => handleUpdateDepartment(dept.id, { name: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      className="form-input"
                    />
                  ) : (
                    <div>
                      {hasRole('system_administrator') ? (
                        <button type="button" className="editable-text" title="Нажмите для редактирования" onClick={() => setEditingDept(dept.id)}>
                          {dept.name}
                        </button>
                      ) : <strong>{dept.name}</strong>}
                      {dept.description && (
                        <div className="department-head">{dept.description}</div>
                      )}
                    </div>
                  )}
                </td>
                <td>
                  <span className={`org-badge ${
                    dept.organization_name?.includes('Судебно') ? 'org-forensic' :
                    dept.organization_name?.includes('Полиция') ? 'org-police' :
                    'org-research'
                  }`}>
                    {dept.organization_name}
                  </span>
                </td>
                <td>
                  <div className="department-stats">
                    <div className="stat-item">
                      <UiIcon name="users" />
                      <span>{dept.user_count || 0} сотрудников</span>
                    </div>
                  </div>
                </td>
                <td>
                  {dept.master_array_id ? (
                    <div className="department-stats">
                      <div className="stat-item">
                        <UiIcon name="archive" />
                        <span>{parseInt(dept.profile_count) || 0} профилей</span>
                      </div>
                    </div>
                  ) : (
                    <span className="user-status-badge user-status-inactive">Не создан</span>
                  )}
                </td>
                <td>
                  <span className="last-login">
                    {formatDateOnlyRu(dept.created_at)}
                  </span>
                </td>
                <td>
                  <span className={`user-status-badge ${dept.is_active ? 'user-status-active' : 'user-status-inactive'}`}>
                    {dept.is_active ? 'Активен' : 'Неактивен'}
                  </span>
                </td>
                {hasRole('system_administrator') && <td>
                  <div className="department-actions">
                    <button
                      onClick={() => setEditingDept(dept.id)}
                      className="department-action-btn department-action-edit btn btn-secondary btn-icon btn-sm"
                      title="Редактировать" aria-label={'Редактировать · ' + dept.name}
                    >
                      <UiIcon name="edit" />
                    </button>
                    {dept.is_active && (
                      <button
                        onClick={() => handleDeactivateDepartment(dept.id)}
                        className="department-action-btn department-action-delete btn btn-secondary btn-icon btn-sm btn-outline-danger"
                        title="Деактивировать" aria-label={'Деактивировать · ' + dept.name}
                      >
                        <UiIcon name="block" />
                      </button>
                    )}
                  </div>
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {departments.length === 0 && (
        <div className="organization-empty-state">
          Отделы не найдены. {hasRole('system_administrator') ? 'Создайте первый отдел для начала работы.' : 'Обратитесь к администратору для создания отделов.'}
        </div>
      )}
    </div>
  );
};

export default DepartmentManager;
