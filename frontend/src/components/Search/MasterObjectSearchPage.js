import { formatDateRu } from '../../../../src/utils/dateFormatter';
import { WORKSPACE_WRITE_ROLES } from '../../../../src/utils/objectTypes';
import React, { useEffect, useState } from 'react';
import { useProfileFieldLabel } from '../../hooks/useProfileFieldLabel';
import { useAuth } from '../../contexts/AuthContext';
import PageHeader from '../Layout/PageHeader';
import UiIcon from '../Common/UiIcon';
import MasterObjectPanelExport from './MasterObjectPanelExport';

const isStaff = object => object?.expertiseType === 'staff';
const objectName = object => (isStaff(object) ? object.fullName : object.sample_name) || 'Без названия';
const staffSource = object => object.source === 'staff' ? 'Эталон сотрудника' : 'Сотрудник · личный массив';

const formatDateTime = value => formatDateRu(value) || '—';

const renderValue = (value) => {
  if (value === null || value === undefined || value === '') {
    return 'Нет данных';
  }

  if (typeof value === 'object') {
    return JSON.stringify(value, null, 2);
  }

  return String(value);
};

const formatLocusValue = (value) => {
  if (value === null || value === undefined) {
    return 'Нет данных';
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? value.join(' / ') : 'Нет данных';
  }

  if (typeof value === 'object') {
    const allele1 = value.allele1 ?? value.Allele1 ?? value.a1;
    const allele2 = value.allele2 ?? value.Allele2 ?? value.a2;

    if (allele1 !== undefined || allele2 !== undefined) {
      return [allele1, allele2].filter((item) => item !== undefined && item !== null && item !== '').join(' / ') || 'Нет данных';
    }

    const entries = Object.entries(value);
    if (entries.length === 0) {
      return 'Нет данных';
    }

    return entries.map(([key, item]) => `${key}: ${item}`).join(', ');
  }

  return String(value);
};

const renderStrData = (strData) => {
  if (!strData || typeof strData !== 'object' || Array.isArray(strData)) {
    return <pre>{renderValue(strData)}</pre>;
  }

  const lociEntries = Object.entries(strData);

  if (lociEntries.length === 0) {
    return <p>Нет данных по локусам.</p>;
  }

  return (
    <div className="master-object-loci-list">
      {lociEntries.map(([locus, value]) => (
        <div key={locus} className="master-object-locus-row">
          <div className="master-object-locus-name">{locus}</div>
          <div className="master-object-locus-value">{formatLocusValue(value)}</div>
        </div>
      ))}
    </div>
  );
};

const MasterObjectSearchPage = () => {
  const fieldLabel = useProfileFieldLabel();
  const { workspaceMode, user } = useAuth();
  const queryHint = workspaceMode
    ? 'Введите номер объекта, ФИО или регистрационный номер сотрудника.'
    : `Введите название объекта, ${fieldLabel('internal_number', 'внутренний номер')}, ${fieldLabel('import_number', 'привоз')} или фрагмент комментария.`;
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [results, setResults] = useState([]);
  const [selectedObjectId, setSelectedObjectId] = useState(null);
  const [selectedObject, setSelectedObject] = useState(null);
  const [loading, setLoading] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [error, setError] = useState('');

  const loadObjectDetails = async (objectId, signal) => {
    if (!objectId) {
      setSelectedObject(null);
      setDetailsLoading(false);
      return;
    }

    try {
      setDetailsLoading(true);
      setError('');
      const token = localStorage.getItem('token');
      const response = await fetch(`/api/profiles/master-objects/${objectId}${workspaceMode ? '?includeStaff=true' : ''}`, {
        signal,
        headers: {
          Authorization: `Bearer ${token}`
        }
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || 'Не удалось загрузить карточку объекта');
      }

      if (!signal.aborted) setSelectedObject(data.object || null);
    } catch (requestError) {
      if (signal.aborted) return;
      setError(requestError.message || 'Не удалось загрузить карточку объекта');
      setSelectedObject(null);
    } finally {
      if (!signal.aborted) setDetailsLoading(false);
    }
  };

  const handleSearch = async (event) => {
    event.preventDefault();

    const trimmedQuery = query.trim();
    if (!trimmedQuery) {
      setSubmittedQuery('');
      setError(queryHint);
      setResults([]);
      setSelectedObject(null);
      setSelectedObjectId(null);
      return;
    }

    try {
      setLoading(true);
      setError('');
      setSubmittedQuery(trimmedQuery);
      const token = localStorage.getItem('token');
      const params = new URLSearchParams({ q: trimmedQuery });
      if (workspaceMode) params.set('includeStaff', 'true');
      const response = await fetch(`/api/profiles/master-objects/search?${params}`, {
        headers: {
          Authorization: `Bearer ${token}`
        }
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || 'Не удалось выполнить поиск');
      }

      const objects = data.objects || [];
      setResults(objects);

      if (objects.length > 0) {
        setSelectedObjectId(objects[0].id);
      } else {
        setSelectedObjectId(null);
        setSelectedObject(null);
      }
    } catch (requestError) {
      setError(requestError.message || 'Не удалось выполнить поиск');
      setResults([]);
      setSelectedObject(null);
      setSelectedObjectId(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    loadObjectDetails(selectedObjectId, controller.signal);
    return () => controller.abort();
  }, [selectedObjectId, workspaceMode]);

  return (
    <div className="master-object-search-page">
      <PageHeader title={workspaceMode ? 'Поиск объектов и сотрудников' : 'Поиск объектов мастер-массива'}
        description={queryHint} />
      <form className="master-object-search-form" role="search" onSubmit={handleSearch}>
        <input
          type="search"
          aria-label={workspaceMode ? 'Поиск объектов и сотрудников' : 'Поиск объектов'}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={workspaceMode ? 'Номер объекта, ФИО или рег. номер' : `Например: объект, ${fieldLabel('internal_number', 'внутренний номер')}, ${fieldLabel('import_number', 'привоз')}, комментарий...`}
          className="master-object-search-input form-input"
        />
        <button type="submit" className="master-object-search-button btn btn-primary" disabled={loading}>
          <UiIcon name="search" />{loading ? 'Поиск…' : workspaceMode ? 'Найти' : 'Найти объект'}
        </button>
      </form>

      {error && (
        <div className="master-object-search-alert" role="alert">
          {error}
        </div>
      )}

      <div role="status" className="master-object-search-feedback">
        {loading ? 'Ищем объекты…' : submittedQuery && !error && !results.length
          ? `По запросу «${submittedQuery}» ничего не найдено. Проверьте написание или сократите запрос.` : null}
      </div>
      {!loading && results.length > 0 && <div className="master-object-search-layout">
        <section className="master-object-search-results" aria-label="Результаты поиска">
          <div className="master-object-search-section-head">
            <h2>Результаты</h2>
            <p role="status">Найдено по запросу «{submittedQuery}» — {results.length}</p>
          </div>
          <div className="master-object-search-result-list">
            {results.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`master-object-search-result-card ${selectedObjectId === item.id ? 'is-active' : ''}`}
                aria-pressed={selectedObjectId === item.id}
                onClick={() => setSelectedObjectId(item.id)}
              >
                <div className="master-object-search-result-top">
                  <strong>{objectName(item)}</strong>
                  <span>{isStaff(item) ? staffSource(item) : item.department_name || 'Без отдела'}</span>
                </div>
                <div className="master-object-search-result-meta">
                  <span>{isStaff(item) ? 'Рег. номер' : fieldLabel('internal_number', 'Внутренний номер')}: {item.internal_number || 'Нет данных'}</span>
                  {!isStaff(item) && <span>{fieldLabel('import_number', 'Привоз')}: {item.import_number || 'Нет данных'}</span>}
                  {item.panelName && <span>Панель: {item.panelName}</span>}
                  <span>Год: {item.year || 'Нет данных'}</span>
                  <span>Изменён: {formatDateTime(item.updated_at)}</span>
                </div>
                {item.comment && (
                  <p className="master-object-search-result-comment">{item.comment}</p>
                )}
              </button>
            ))}
          </div>
        </section>

        <section className="master-object-search-details" aria-label="Карточка объекта" aria-busy={detailsLoading}>
          {detailsLoading || (selectedObject && selectedObject.id !== selectedObjectId) ? (
            <div className="master-object-search-empty" role="status">Загружаем карточку…</div>
          ) : !selectedObject ? (
            <div className="master-object-search-empty">Нет данных для выбранного объекта.</div>
          ) : (
            <div className="master-object-card">
              <div className="master-object-card-header">
                <div>
                  <h2>{objectName(selectedObject)}</h2>
                  {isStaff(selectedObject) ? <p>{staffSource(selectedObject)}</p> : <p>
                    {selectedObject.master_array_name || 'Мастер-массив не указан'}
                    {' · '}
                    {selectedObject.department_name || 'Отдел не указан'}
                  </p>}
                </div>
                <div className="master-object-card-badge" data-active={!!selectedObject.is_active}>
                  {selectedObject.is_active ? 'Активен' : 'Неактивен'}
                </div>
              </div>

              {selectedObject.id === selectedObjectId &&
                (selectedObject.source !== 'staff_workspace' || WORKSPACE_WRITE_ROLES.includes(user?.role)) &&
                <MasterObjectPanelExport key={selectedObject.id} objectId={selectedObject.id} includeStaff={workspaceMode} />}

              <div className="master-object-card-block">
                <h3>STR и связанные данные</h3>
                {renderStrData(selectedObject.str_data)}
              </div>

              <div className="master-object-card-grid">
                <div className="master-object-card-field">
                  <span>{isStaff(selectedObject) ? 'Регистрационный номер' : fieldLabel('internal_number', 'Внутренний номер')}</span>
                  <strong>{selectedObject.internal_number || 'Нет данных'}</strong>
                </div>
                {!isStaff(selectedObject) && <div className="master-object-card-field">
                  <span>{fieldLabel('import_number', 'Привоз')}</span>
                  <strong>{selectedObject.import_number || 'Нет данных'}</strong>
                </div>}
                <div className="master-object-card-field">
                  <span>Год</span>
                  <strong>{selectedObject.year || 'Нет данных'}</strong>
                </div>
                <div className="master-object-card-field">
                  <span>Создан</span>
                  <strong>{formatDateTime(selectedObject.created_at)}</strong>
                </div>
                {!isStaff(selectedObject) && <>
                <div className="master-object-card-field">
                  <span>Создал</span>
                  <strong>{selectedObject.created_by_username || 'Нет данных'}</strong>
                </div>
                <div className="master-object-card-field">
                  <span>Кем изменён</span>
                  <strong>{selectedObject.last_modified_by || 'Нет данных'}</strong>
                </div>
                <div className="master-object-card-field">
                  <span>Отдел</span>
                  <strong>{selectedObject.department_name || 'Нет данных'}</strong>
                </div>
                <div className="master-object-card-field">
                  <span>Комментарий обновлён</span>
                  <strong>{formatDateTime(selectedObject.comment_updated_at)}</strong>
                </div>
                </>}
                <div className="master-object-card-field">
                  <span>Последнее изменение</span>
                  <strong>{formatDateTime(selectedObject.updated_at)}</strong>
                </div>
              </div>

              <div className="master-object-card-block">
                <h3>Комментарий</h3>
                <p>{selectedObject.comment || 'Комментарий отсутствует.'}</p>
                {!isStaff(selectedObject) && <small>Автор/обновил: {selectedObject.comment_updated_by || 'Нет данных'}</small>}
              </div>

              {!isStaff(selectedObject) && <div className="master-object-card-block">
                <h3>История по объекту</h3>
                {selectedObject.timeline && selectedObject.timeline.length > 0 ? (
                  <div className="master-object-timeline">
                    {selectedObject.timeline.map((event) => (
                      <div key={`${event.type}-${event.timestamp}`} className="master-object-timeline-item">
                        <strong>{event.label}</strong>
                        <span>{formatDateTime(event.timestamp)}</span>
                        <small>{event.actor || 'Исполнитель не указан'}</small>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p>История изменений пока отсутствует.</p>
                )}
              </div>}

              {!isStaff(selectedObject) && <details className="master-object-card-block">
                <summary>Метаданные объекта</summary>
                <pre>{renderValue(selectedObject.metadata)}</pre>
              </details>}
            </div>
          )}
        </section>
      </div>}
    </div>
  );
};

export default MasterObjectSearchPage;
