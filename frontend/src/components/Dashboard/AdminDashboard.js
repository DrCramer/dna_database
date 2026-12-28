import { formatDateOnlyRu } from '../../../../src/utils/dateFormatter';
import UiIcon from '../Common/UiIcon';
import PageHeader from '../Layout/PageHeader';
import React, { useState, useEffect } from 'react';
import { BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { useProfileFieldLabel } from '../../hooks/useProfileFieldLabel';

const AdminDashboard = ({ onNavigate }) => {
  const fieldLabel = useProfileFieldLabel();
  const [activeTab, setActiveTab] = useState('summary');
  const [kpiData, setKpiData] = useState(null);
  const [monthlyData, setMonthlyData] = useState([]);
  const [statusData, setStatusData] = useState([]);
  const [profilesInWork, setProfilesInWork] = useState([]);
  const [filters, setFilters] = useState({
    year: '',
    import_number: '',
    realtime_status: ''
  });
  const [filterOptions, setFilterOptions] = useState({
    years: [],
    importNumbers: [],
    realtimeStatuses: []
  });
  const [duplicateSearch, setDuplicateSearch] = useState('');
  const [duplicateResults, setDuplicateResults] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0 });

  const [searching, setSearching] = useState(false);
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [profilesError, setProfilesError] = useState('');
  const [searchError, setSearchError] = useState('');
  const statusColor = status => status === 'active' ? 'var(--brand-primary)' : 'var(--status-neutral)';

  // Загрузка KPI данных
  useEffect(() => {
    Promise.all([loadKPIData(), loadMonthlyStats(), loadStatusDistribution()]).finally(() => setLoading(false));
    loadFilterOptions();
  }, []);

  // Загрузка профилей в работе при изменении фильтров
  useEffect(() => {
    if (activeTab === 'in-work') {
      const controller = new AbortController();
      loadProfilesInWork(controller.signal);
      return () => controller.abort();
    }
  }, [activeTab, filters, pagination.page]);

  const loadKPIData = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/analytics/kpi', {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to load KPI data');

      const result = await response.json();
      setKpiData(result.data);
    } catch (err) {
      console.error('Error loading KPI:', err);
      setError('Не удалось загрузить сводные показатели. Обновите страницу.');
    }
  };

  const loadMonthlyStats = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/analytics/monthly-stats', {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to load monthly stats');

      const result = await response.json();
      setMonthlyData(result.data);
    } catch (err) {
      console.error('Error loading monthly stats:', err);
      setError('Не удалось загрузить динамику по месяцам. Обновите страницу.');
    }
  };

  const loadStatusDistribution = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/analytics/status-distribution', {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to load status distribution');

      const result = await response.json();
      setStatusData(result.data);
    } catch (err) {
      console.error('Error loading status distribution:', err);
      setError('Не удалось загрузить статусы образцов. Обновите страницу.');
    }
  };

  const loadFilterOptions = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/analytics/filters', {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to load filter options');

      const result = await response.json();
      setFilterOptions(result.data);
    } catch (err) {
      console.error('Error loading filter options:', err);
    }
  };

  const loadProfilesInWork = async (signal) => {
    setLoadingProfiles(true);
    setProfilesError('');
    try {
      const token = localStorage.getItem('token');
      const params = new URLSearchParams({
        page: pagination.page,
        limit: pagination.limit,
        ...filters
      });

      const response = await fetch(`/api/analytics/profiles-in-work?${params}`, {
        signal,
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to load profiles in work');

      const result = await response.json();
      if (signal.aborted) return;
      setProfilesInWork(result.data.profiles);
      setPagination(prev => ({ ...prev, total: result.data.pagination.total }));
    } catch (err) {
      if (!signal.aborted) setProfilesError('Не удалось загрузить профили. Обновите страницу.');
    } finally {
      if (!signal.aborted) setLoadingProfiles(false);
    }
  };

  const handleFindDuplicates = async () => {
    if (!duplicateSearch.trim() || searching) return;
    setSearching(true);
    setDuplicateResults(null);
    setSearchError('');

    try {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/analytics/find-duplicates', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ military_unit_number: duplicateSearch })
      });

      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.error || 'Не удалось найти дубликаты');
      }

      const result = await response.json();
      setDuplicateResults(result.data);
    } catch (err) {
      console.error('Error finding duplicates:', err);
      setSearchError(err.message);
    } finally {
      setSearching(false);
    }
  };

  const handleFilterChange = (key, value) => {
    setFilters(prev => ({ ...prev, [key]: value }));
    setPagination(prev => ({ ...prev, page: 1 }));
  };

  const getRealtimeStatusBadge = (status) => {
    const badges = {
      'loaded': { text: 'Загружено', class: 'badge-success' },
      'pending': { text: 'Ожидается', class: 'badge-warning' },
      'not_assigned': { text: 'Не назначено', class: 'badge-danger' }
    };

    const badge = badges[status] || badges.not_assigned;
    return (
      <span className={`realtime-badge ${badge.class}`}>
        {badge.text}
      </span>
    );
  };

  if (loading) {
    return (
      <div className="admin-dashboard-loading" role="status">
        <p>Загрузка аналитики…</p>
      </div>
    );
  }

  return (
    <div className="admin-dashboard analytics-dashboard-page">
      <PageHeader title="Аналитика" description="Сводка по профилям, обработке образцов и совпадениям."
        actions={<button onClick={() => onNavigate('/dashboard')} className="btn btn-secondary">На главную</button>} />

      {/* Tabs */}
      <div className="dashboard-tabs" role="group" aria-label="Разделы аналитики">
        <button
          className={`tab-button btn btn-ghost ${activeTab === 'summary' ? 'active' : ''}`}
          aria-pressed={activeTab === 'summary'}
          onClick={() => setActiveTab('summary')}
        >
          <UiIcon name="chart" /> Сводка
        </button>
        <button
          className={`tab-button btn btn-ghost ${activeTab === 'in-work' ? 'active' : ''}`}
          aria-pressed={activeTab === 'in-work'}
          onClick={() => setActiveTab('in-work')}
        >
          <UiIcon name="file" /> Данные в работе
        </button>
        <button
          className={`tab-button btn btn-ghost ${activeTab === 'duplicates' ? 'active' : ''}`}
          aria-pressed={activeTab === 'duplicates'}
          onClick={() => setActiveTab('duplicates')}
        >
          <UiIcon name="search" /> Анализ дубликатов
        </button>
      </div>

      {/* Tab Content */}
      <div className="dashboard-content">
        {/* Summary Tab */}
        {activeTab === 'summary' && (
          <>
            {error && <div role="alert" className="alert alert-error">{error}</div>}
            <div className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-content">
                  <div className="kpi-value">{kpiData?.totalProfiles?.toLocaleString('ru-RU') ?? '—'}</div>
                  <div className="kpi-label">Всего профилей в базе</div>
                </div>
              </div>

              <div className="kpi-card">
                <div className="kpi-content">
                  <div className="kpi-value">
                    {kpiData?.processedThisMonth?.toLocaleString('ru-RU') ?? '—'}
                    {Number.isFinite(kpiData?.growthPercentage) && kpiData.growthPercentage !== 0 && (
                      <span className={`kpi-growth ${kpiData?.growthPercentage > 0 ? 'positive' : 'negative'}`}>
                        {kpiData.growthPercentage > 0 ? '+' : '−'}{Math.abs(kpiData?.growthPercentage)}%
                      </span>
                    )}
                  </div>
                  <div className="kpi-label">Обработано за месяц</div>
                </div>
              </div>

              <div className="kpi-card">
                <div className="kpi-content">
                  <div className="kpi-value">{kpiData?.totalMatches?.toLocaleString('ru-RU') ?? '—'}</div>
                  <div className="kpi-label">Выявлено совпадений</div>
                </div>
              </div>

              <div className="kpi-card realtime-card">
                <div className="kpi-content">
                  <div className="kpi-value">{kpiData?.awaitingRealtime?.toLocaleString('ru-RU') ?? '—'}</div>
                  <div className="kpi-label">Ожидают данных RealTime</div>
                </div>
              </div>
            </div>

            {/* Charts */}
            <div className="charts-grid">
              {/* Bar Chart */}
              <div className="chart-card">
                <h2 className="chart-title">Динамика обработки образцов по месяцам</h2>
                {!monthlyData.length ? <p className="analytics-empty-cell">Нет данных за этот период</p> : <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={monthlyData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" />
                    <XAxis
                      dataKey="month"
                      stroke="var(--text-secondary)"
                      tick={{ fill: 'var(--text-secondary)' }}
                    />
                    <YAxis
                      stroke="var(--text-secondary)"
                      tick={{ fill: 'var(--text-secondary)' }}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--bg-card)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '8px'
                      }}
                    />
                    <Legend />
                    <Bar dataKey="count" fill="var(--brand-primary)" name="Количество профилей" />
                  </BarChart>
                </ResponsiveContainer>}
              </div>

              {/* Pie Chart */}
              <div className="chart-card">
                <h2 className="chart-title">Статусы образцов</h2>
                {!statusData.length ? <p className="analytics-empty-cell">Нет данных о статусах</p> : <>
                <ResponsiveContainer width="100%" height={220}>
                  <PieChart>
                    <Pie
                      data={statusData}
                      cx="50%"
                      cy="50%"
                      labelLine={false}
                      outerRadius={80}
                      fill="var(--brand-primary)"
                      dataKey="value"
                    >
                      {statusData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={statusColor(entry.status)} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--bg-card)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '8px'
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <ul className="analytics-status-list">
                  {statusData.map(item => <li key={item.status || item.name}>
                    <span aria-hidden="true" style={{ backgroundColor: statusColor(item.status) }} />
                    {item.name}<strong>{item.value.toLocaleString('ru-RU')}</strong>
                  </li>)}
                </ul>
                </>}
              </div>
            </div>
          </>
        )}

        {/* In Work Tab */}
        {activeTab === 'in-work' && (
          <div className="in-work-section">
            {/* Filters */}
            <div className="filters-row">
              <div className="filter-group">
                <label htmlFor="analytics-year">Год</label>
                <select id="analytics-year"
                  value={filters.year}
                  onChange={(e) => handleFilterChange('year', e.target.value)}
                  className="filter-select form-select"
                >
                  <option value="">Все</option>
                  {filterOptions.years.map(year => (
                    <option key={year} value={year}>{year}</option>
                  ))}
                </select>
              </div>

              <div className="filter-group">
                <label htmlFor="analytics-import_number">{fieldLabel('import_number', 'Привоз')}</label>
                <select id="analytics-import_number"
                  value={filters.import_number}
                  onChange={(e) => handleFilterChange('import_number', e.target.value)}
                  className="filter-select form-select"
                >
                  <option value="">Все</option>
                  {filterOptions.importNumbers.map(num => (
                    <option key={num} value={num}>{num}</option>
                  ))}
                </select>
              </div>

              <div className="filter-group">
                <label htmlFor="analytics-realtime_status">Статус RT</label>
                <select id="analytics-realtime_status"
                  value={filters.realtime_status}
                  onChange={(e) => handleFilterChange('realtime_status', e.target.value)}
                  className="filter-select form-select"
                >
                  <option value="">Все</option>
                  {filterOptions.realtimeStatuses.map(status => (
                    <option key={status.value} value={status.value}>{status.label}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Table */}
            <div className="table-container">
              <table className="data-table table table-striped">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Год</th>
                    <th>{fieldLabel('import_number', 'Привоз')}</th>
                    <th>{fieldLabel('internal_number', 'Внутренний №')}</th>
                    <th>Статус ДНК-профиля</th>
                    <th>Данные RealTime</th>
                  </tr>
                </thead>
                <tbody>
                  {loadingProfiles || profilesError || profilesInWork.length === 0 ? (
                    <tr>
                      <td colSpan="6" className="analytics-empty-cell">
                        <span role={profilesError ? 'alert' : 'status'}>{loadingProfiles ? 'Загрузка профилей…' : profilesError || 'По выбранным фильтрам профилей нет'}</span>
                      </td>
                    </tr>
                  ) : (
                    profilesInWork.map(profile => (
                      <tr key={profile.id}>
                        <td>{profile.id}</td>
                        <td>{profile.year || '-'}</td>
                        <td>{profile.import_number || '-'}</td>
                        <td>{profile.internal_number || '-'}</td>
                        <td>
                          <span className="status-badge active">Активен</span>
                        </td>
                        <td>{getRealtimeStatusBadge(profile.realtime_status)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {!profilesError && !loadingProfiles && pagination.total > pagination.limit && (
              <div className="pagination">
                <button
                  onClick={() => setPagination(prev => ({ ...prev, page: Math.max(1, prev.page - 1) }))}
                  disabled={pagination.page === 1}
                  className="btn-secondary btn-sm btn"
                >
                  Назад
                </button>
                <span className="pagination-info">
                  Страница {pagination.page} из {Math.ceil(pagination.total / pagination.limit)}
                </span>
                <button
                  onClick={() => setPagination(prev => ({ ...prev, page: Math.min(Math.ceil(pagination.total / pagination.limit), prev.page + 1) }))}
                  disabled={pagination.page >= Math.ceil(pagination.total / pagination.limit)}
                  className="btn-secondary btn-sm btn"
                >
                  Далее
                </button>
              </div>
            )}
          </div>
        )}

        {/* Duplicates Tab */}
        {activeTab === 'duplicates' && (
          <div className="duplicates-section">
            <div className="search-card">
              <h2 className="section-title">Поиск дубликатов</h2>
              <p className="section-description">
                Введите {fieldLabel('sample_name', 'номер воинской части')} для поиска всех профилей с этим номером
              </p>

              <form className="search-row" onSubmit={event => { event.preventDefault(); handleFindDuplicates(); }}>
                <input
                  type="text"
                  value={duplicateSearch}
                  onChange={(e) => setDuplicateSearch(e.target.value)}
                  placeholder={`Введите ${fieldLabel('sample_name', '№ в в/ч')}`}
                  className="search-input form-input"
                  aria-label={fieldLabel('sample_name', 'Номер в/ч')}
                  disabled={searching}
                />
                <button
                  type="submit" disabled={searching || !duplicateSearch.trim()}
                  className="btn-primary btn"
                >
                  {searching ? 'Идёт поиск…' : 'Найти дубликаты'}
                </button>
              </form>
              {searchError && <div className="alert alert-error" role="alert">{searchError}</div>}

              {duplicateResults && (
                <div className="results-section">
                  <div className="results-header" role="status">
                    <h4>Найдено {duplicateResults.count} совпадений</h4>
                    <p>{fieldLabel('sample_name', 'Номер в/ч')}: <strong>{duplicateResults.military_unit_number}</strong></p>
                  </div>

                  {duplicateResults.count > 0 && (
                    <div className="table-container">
                      <table className="data-table table table-striped">
                        <thead>
                          <tr>
                            <th>{fieldLabel('internal_number', 'Внутренний №')}</th>
                            <th>Год</th>
                            <th>{fieldLabel('import_number', 'Привоз')}</th>
                            <th>Статус</th>
                            <th>Дата загрузки</th>
                          </tr>
                        </thead>
                        <tbody>
                          {duplicateResults.duplicates.map(dup => (
                            <tr key={dup.id}>
                              <td>{dup.internal_number || '-'}</td>
                              <td>{dup.year || '-'}</td>
                              <td>{dup.import_number || '-'}</td>
                              <td>
                                {dup.is_active ? (
                                  <span className="status-badge active">Активный</span>
                                ) : (
                                  <span className="status-badge inactive">Деактивирован</span>
                                )}
                              </td>
                              <td>{formatDateOnlyRu(dup.upload_date)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AdminDashboard;
