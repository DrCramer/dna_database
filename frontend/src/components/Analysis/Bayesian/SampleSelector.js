import { formatDateRu } from '../../../../../src/utils/dateFormatter';
/**
 * Sample Selector Component
 *
 * Provides interface for selecting genetic samples from database
 * Supports filtering by type (regular samples, reference profiles)
 * Requirements: 9.1 - Sample selection interface
 */

import UiIcon from '../../Common/UiIcon';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useProfileFieldLabel } from '../../../hooks/useProfileFieldLabel';

const formatDate = date => formatDateRu(date) || 'Дата неизвестна';

// Calculate quality indicator from profile data
const calculateQualityFromProfile = (profile) => {
    // Проверяем разные возможные поля для STR данных
    const strDataField = profile.strData || profile.str_data || profile.profile_data || profile.loci_data;
    if (!strDataField) return 'low';

    try {
        const strData = typeof strDataField === 'string' ? JSON.parse(strDataField) : strDataField;
        if (!strData || typeof strData !== 'object') return 'low';

        // Count analyzed loci
        let analyzedLoci = 0;
        let totalLoci = 0;

        for (const [locus, data] of Object.entries(strData)) {
            totalLoci++;
            if (data && data.allele1 && data.allele2 &&
                data.allele1 !== '0' && data.allele2 !== '0' &&
                data.allele1 !== '' && data.allele2 !== '' &&
                data.allele1 !== 'null' && data.allele2 !== 'null') {
                analyzedLoci++;
            }
        }

        const completeness = totalLoci > 0 ? analyzedLoci / totalLoci : 0;

        if (completeness >= 0.8) return 'high';
        if (completeness >= 0.6) return 'medium';
        return 'low';
    } catch (error) {
        console.warn('Error calculating quality:', error);
        return 'low';
    }
};

// Highlight search term in text
const highlightSearchTerm = (text, searchTerm) => {
    if (!searchTerm || !text) return text;

    const regex = new RegExp(`(${searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    const parts = text.split(regex);

    return parts.map((part, index) =>
        regex.test(part) ?
            <mark key={index}>{part}</mark> :
            part
    );
};

const SampleSelector = ({
    inputId,
    selectedSample,
    onSampleSelect,
    disabled = false,
    placeholder = "Поиск по номеру образца, ID или привозу",
    excludeSample = null,
    filterType = "all" // "all", "reference", "regular"
}) => {
    const fieldLabel = useProfileFieldLabel();
    const [samples, setSamples] = useState([]);
    const [filteredSamples, setFilteredSamples] = useState([]);
    const [searchTerm, setSearchTerm] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [showDropdown, setShowDropdown] = useState(false);

    const [activeIndex, setActiveIndex] = useState(-1);
    const listId = inputId + '-options';

    // Refs for dynamic positioning
    const selectorRef = useRef(null);
    const dropdownRef = useRef(null);
    useEffect(() => {
        setActiveIndex(-1);
    }, [filteredSamples]);

    useEffect(() => {
        if (showDropdown && activeIndex >= 0) {
            document.getElementById(listId + '-' + activeIndex)?.scrollIntoView({ block: 'nearest' });
        }
    }, [activeIndex, listId, showDropdown]);

    // Dynamic dropdown positioning function
    const positionDropdown = useCallback(() => {
        if (!selectorRef.current || !dropdownRef.current) return;

        const selectElement = selectorRef.current;
        const dropdownElement = dropdownRef.current;
        const rect = selectElement.getBoundingClientRect();
        const viewportHeight = window.innerHeight;
        const viewportWidth = window.innerWidth;
        const spaceBelow = viewportHeight - rect.bottom;
        const spaceAbove = rect.top;

        // Сброс всех стилей позиционирования
        dropdownElement.style.position = 'fixed';
        dropdownElement.style.left = `${rect.left}px`;
        dropdownElement.style.width = `${rect.width}px`;
        dropdownElement.style.zIndex = '99999';

        // Определяем направление открытия
        if (spaceBelow >= 200 || spaceBelow > spaceAbove) {
            // Открываем вниз
            dropdownElement.style.top = `${rect.bottom + 2}px`;
            dropdownElement.style.bottom = 'auto';
            dropdownElement.style.maxHeight = `${Math.min(spaceBelow - 20, 300)}px`;
            dropdownElement.style.borderRadius = '8px';
        } else {
            // Открываем вверх
            dropdownElement.style.bottom = `${viewportHeight - rect.top + 2}px`;
            dropdownElement.style.top = 'auto';
            dropdownElement.style.maxHeight = `${Math.min(spaceAbove - 20, 300)}px`;
            dropdownElement.style.borderRadius = '8px';
        }

        // Проверяем, не выходит ли за правый край экрана
        if (rect.left + rect.width > viewportWidth - 20) {
            dropdownElement.style.left = `${viewportWidth - rect.width - 20}px`;
        }

        // Проверяем, не выходит ли за левый край экрана
        if (rect.left < 20) {
            dropdownElement.style.left = '20px';
            dropdownElement.style.width = `${Math.min(rect.width, viewportWidth - 40)}px`;
        }
    }, []);

    // Update dropdown position when it's shown
    useEffect(() => {
        if (showDropdown) {
            positionDropdown();

            // Reposition on window resize or scroll
            const handleReposition = () => {
                if (showDropdown) {
                    positionDropdown();
                }
            };

            window.addEventListener('resize', handleReposition);
            window.addEventListener('scroll', handleReposition, true);

            return () => {
                window.removeEventListener('resize', handleReposition);
                window.removeEventListener('scroll', handleReposition, true);
            };
        }
    }, [showDropdown, positionDropdown]);

    // Load samples from database using accessible profiles API
    useEffect(() => {
        const controller = new AbortController();
        setIsLoading(true);
        setLoadError('');
        const loadSamples = async () => {
            try {
                // Get auth token from localStorage
                const token = localStorage.getItem('token');
                if (!token) {
                    setLoadError('Войдите в систему для загрузки образцов.');
                    setSamples([]);
                    return;
                }

                let apiUrl;
                if (searchTerm && searchTerm.trim().length > 0) {
                    // Use search API for specific search terms
                    apiUrl = `/api/profiles/search?q=${encodeURIComponent(searchTerm.trim())}&limit=50`;
                } else {
                    // For initial load, use the accessible profiles endpoint
                    apiUrl = '/api/profiles/accessible?limit=100';
                }

                const response = await fetch(apiUrl, {
                    signal: controller.signal,
                    headers: {
                        'Authorization': `Bearer ${token}`,
                        'Content-Type': 'application/json'
                    }
                });

                if (response.ok) {
                    const data = await response.json();
                    const profiles = data.profiles || data || [];

                    // Convert API data to our format
                    const convertedSamples = profiles.map(profile => {
                        // Определяем отображаемое имя: ВСЕГДА приоритет internal_number
                        let displayName;
                        if (profile.internal_number && profile.internal_number.trim()) {
                            // Если есть internal_number (оригинальный номер из Excel), ВСЕГДА используем его
                            displayName = profile.internal_number.trim();
                        } else {
                            // Fallback только если internal_number отсутствует
                            displayName = profile.sample_name || `Образец неизвестен`;
                        }

                        const converted = {
                            id: profile.id, // Используем реальный UUID как ID
                            name: displayName, // Понятное имя для пользователя
                            sampleName: profile.sample_name || profile.sampleName || '', // Сгенерированный уникальный идентификатор (для технических целей)
                            internalNumber: profile.internal_number || '', // Оригинальный номер из Excel (Sample Name)
                            import_number: profile.import_number || profile.privoz || '', // Номер привоза
                            privoz: profile.import_number || profile.privoz || '', // Для обратной совместимости
                            type: profile.profile_type === 'reference' ? 'reference' : 'regular',
                            date: formatDate(profile.upload_date || profile.uploadDate || profile.created_at),
                            quality: calculateQualityFromProfile(profile),
                            // Добавляем поисковую строку для клиентского поиска
                            searchString: [
                                displayName,
                                profile.sample_name || '',
                                profile.internal_number || '',
                                profile.import_number || profile.privoz || ''
                            ].filter(Boolean).join(' ').toLowerCase(),
                            rawData: {
                                ...profile,
                                str_data: profile.strData || profile.str_data || profile.profile_data // Нормализуем поле STR данных
                            }
                        };

                        return converted;
                    });

                    setSamples(convertedSamples);
                } else {
                    setLoadError(response.status === 401
                        ? 'Сессия истекла. Войдите в систему ещё раз.'
                        : 'Не удалось загрузить образцы. Повторите поиск.');
                    setSamples([]);
                }
            } catch {
                if (controller.signal.aborted) return;
                setLoadError('Не удалось загрузить образцы. Проверьте соединение и повторите поиск.');
                setSamples([]);
            } finally {
                if (!controller.signal.aborted) setIsLoading(false);
            }
        };

        // Debounce search requests
        const timeoutId = setTimeout(() => {
            loadSamples();
        }, searchTerm ? 300 : 0); // 300ms delay for search, immediate for initial load

        return () => {
            clearTimeout(timeoutId);
            controller.abort();
        };
    }, [searchTerm]); // Re-run when search term changes

    // Filter samples based on type filter, exclusions, and client-side search
    useEffect(() => {
        let filtered = samples;

        // Apply client-side search if we have a search term
        if (searchTerm && searchTerm.trim().length > 0) {
            const searchLower = searchTerm.toLowerCase().trim();
            filtered = filtered.filter(sample =>
                sample.searchString && sample.searchString.includes(searchLower)
            );
        }

        // Apply type filter
        if (filterType === 'reference') {
            filtered = filtered.filter(sample => sample.type === 'reference');
        } else if (filterType === 'regular') {
            filtered = filtered.filter(sample => sample.type === 'regular');
        }

        // Exclude specific sample
        if (excludeSample) {
            filtered = filtered.filter(sample => sample.id !== excludeSample.id);
        }

        setFilteredSamples(filtered);
    }, [samples, filterType, excludeSample, searchTerm]); // Added searchTerm back for client-side filtering

    // Handle search input change
    const handleSearchChange = useCallback((e) => {
        setSearchTerm(e.target.value);
        setShowDropdown(true);
    }, []);

    // Handle sample selection
    const handleSampleClick = useCallback((sample) => {
        onSampleSelect(sample);
        setShowDropdown(false);
        setSearchTerm('');
        setActiveIndex(-1);
    }, [onSampleSelect]);

    // Handle input focus
    const handleInputFocus = useCallback(() => {
        if (!disabled) {
            setShowDropdown(true);
        }
    }, [disabled]);

    const handleInputKeyDown = (event) => {
        if (event.key === 'Escape' && showDropdown) {
            event.stopPropagation();
            setShowDropdown(false);
            setActiveIndex(-1);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setShowDropdown(true);
            if (!isLoading && filteredSamples.length) {
                const last = filteredSamples.length - 1;
                setActiveIndex(previous => event.key === 'ArrowDown'
                    ? Math.min(last, previous + 1)
                    : previous < 0 ? last : Math.max(0, previous - 1));
            }
        } else if (event.key === 'Enter' && showDropdown && !isLoading && filteredSamples[activeIndex]) {
            event.preventDefault();
            handleSampleClick(filteredSamples[activeIndex]);
        }
    };

    // Handle dropdown click outside
    useEffect(() => {
        const handleClickOutside = (event) => {
            if (selectorRef.current && !selectorRef.current.contains(event.target) &&
                dropdownRef.current && !dropdownRef.current.contains(event.target)) {
                setShowDropdown(false);
            }
        };

        if (showDropdown) {
            document.addEventListener('mousedown', handleClickOutside);
            return () => {
                document.removeEventListener('mousedown', handleClickOutside);
            };
        }
    }, [showDropdown]);

    // Clear selection
    const clearSelection = useCallback(() => {
        if (!disabled) {
            onSampleSelect(null);
            setSearchTerm('');
        }
    }, [disabled, onSampleSelect]);

    // Get quality indicator color
    const getQualityColor = (quality) => {
        switch (quality) {
            case 'high': return 'var(--status-success)';
            case 'medium': return 'var(--status-warning)';
            case 'low': return 'var(--status-danger)';
            default: return 'var(--text-secondary)';
        }
    };

    return (
        <>
            <div className={`sample-selector ${disabled ? 'disabled' : ''}`} ref={selectorRef}>
                <div className="selector-input-container input-group">
                    <input
                        id={inputId}
                        role="combobox"
                        aria-expanded={showDropdown}
                        aria-controls={showDropdown ? listId : undefined}
                        aria-activedescendant={showDropdown && !isLoading && filteredSamples[activeIndex] ? listId + '-' + activeIndex : undefined}
                        aria-autocomplete="list"
                        autoComplete="off"
                        type="text"
                        className="selector-input form-input"
                        placeholder={selectedSample ? selectedSample.name : fieldLabel('internal_number', placeholder)}
                        value={searchTerm}
                        onChange={handleSearchChange}
                        onFocus={handleInputFocus}
                        onClick={handleInputFocus}
                        onKeyDown={handleInputKeyDown}
                        onBlur={() => { setShowDropdown(false); setActiveIndex(-1); }}
                        disabled={disabled}
                    />

                    {selectedSample && (
                        <button
                            className="clear-button btn btn-secondary btn-icon btn-sm"
                            onClick={clearSelection}
                            disabled={disabled}
                            title="Очистить выбор"
                        >
                            <UiIcon name="close" />
                        </button>
                    )}

                    <UiIcon name="chevron" className="sample-chevron" />
                </div>

                {/* Selected Sample Info */}
                {selectedSample && !showDropdown && (
                    <div className="selected-sample-info">
                        <div className="sample-details">
                            <span className="sample-id">{selectedSample.name}</span> {/* Понятное имя пользователя */}
                            {selectedSample.sampleName && selectedSample.sampleName.trim() && (
                                <span className="sample-name-tech" title="Техническое имя образца">
                                    <UiIcon name="file" /> {selectedSample.sampleName}
                                </span>
                            )}
                            {selectedSample.import_number && selectedSample.import_number.trim() && (
                                <span className="sample-privoz" title="Привоз">
                                    Привоз {selectedSample.import_number}
                                </span>
                            )}
                            <span className="sample-date">{selectedSample.date}</span>
                            <div
                                className="quality-indicator"
                                style={{ backgroundColor: getQualityColor(selectedSample.quality) }}
                                title={`Качество: ${selectedSample.quality}`}
                            />
                        </div>
                    </div>
                )}
            </div>

            {showDropdown && (
                <div className="selector-dropdown" ref={dropdownRef} id={listId} role="listbox" aria-label="Образцы" aria-busy={isLoading} onMouseDown={event => event.preventDefault()}>
                    {isLoading ? (
                        <div className="dropdown-loading">Загрузка образцов...</div>
                    ) : loadError ? (
                        <div className="dropdown-empty" role="alert">{loadError}</div>
                    ) : filteredSamples.length === 0 ? (
                        <div className="dropdown-empty">
                            {searchTerm ? 'Образцы не найдены' : 'Нет доступных образцов'}
                        </div>
                    ) : (
                        <div className="dropdown-list">
                            {filteredSamples.map((sample, index) => (
                                <div
                                    key={sample.id}
                                    id={listId + '-' + index}
                                    role="option"
                                    aria-selected={selectedSample?.id === sample.id}
                                    className={`dropdown-item ${selectedSample?.id === sample.id ? 'selected' : ''} ${index === activeIndex ? 'is-focused' : ''}`}
                                    onClick={() => handleSampleClick(sample)}
                                >
                                    <div className="sample-info">
                                        <div className="sample-header">
                                            <span className="sample-name">
                                                {searchTerm ? highlightSearchTerm(sample.name, searchTerm) : sample.name}
                                            </span>
                                            <span className="sample-type">
                                                {sample.type === 'reference' ? 'Эталон' : 'Образец'}
                                            </span>
                                        </div>
                                        <div className="sample-meta">
                                            <span className="sample-id">
                                                {fieldLabel('internal_number', 'Номер')}: {searchTerm ? highlightSearchTerm(sample.internalNumber || sample.name, searchTerm) : (sample.internalNumber || sample.name)}
                                            </span>
                                            {sample.sampleName && sample.sampleName.trim() && (
                                                <span className="sample-name-tech" title="Техническое имя образца">
                                                    <UiIcon name="file" /> {searchTerm ? highlightSearchTerm(sample.sampleName, searchTerm) : sample.sampleName}
                                                </span>
                                            )}
                                            {sample.import_number && sample.import_number.trim() && (
                                                <span className="sample-privoz" title="Привоз">
                                                    Привоз {searchTerm ? highlightSearchTerm(sample.import_number, searchTerm) : sample.import_number}
                                                </span>
                                            )}
                                            <span className="sample-date">{sample.date}</span>
                                            <div
                                                className="quality-indicator"
                                                style={{ backgroundColor: getQualityColor(sample.quality) }}
                                                title={`Качество: ${sample.quality}`}
                                            />
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </>
    );
};

export default SampleSelector;
