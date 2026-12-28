#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_dir"

if [[ ! -f .env || ! -f config/encryption.key ]]; then
    echo 'Missing .env or encryption key. Restore the original files before updating.' >&2
    exit 1
fi
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    echo 'Tracked project files have local changes. Save or commit them before updating.' >&2
    git status --short
    exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
    echo 'Docker Compose v2 is required.' >&2
    exit 1
fi

mkdir -p runtime/backups
backup_file="runtime/backups/dna_analysis_$(date -u +%Y%m%d_%H%M%S).sql"
echo "Creating backup: $backup_file"
if ! docker compose exec -T db pg_dump -U dna_user -d dna_analysis > "$backup_file"; then
    rm -f "$backup_file"
    echo 'Backup failed; update cancelled.' >&2
    exit 1
fi
if [[ ! -s "$backup_file" ]]; then
    rm -f "$backup_file"
    echo 'Backup is empty; update cancelled.' >&2
    exit 1
fi

old_revision="$(git rev-parse HEAD)"
git pull --ff-only origin main
schema_changes="$(git diff --name-only "$old_revision" HEAD -- database/schema.sql database/migrations/)"
if [[ -n "$schema_changes" ]]; then
    known_release=true
    while IFS= read -r changed_file; do
        case "$changed_file" in
            database/schema.sql|database/migrations/031_allele_references.sql|database/migrations/032_genetic_profile_year_identity.sql|database/migrations/033_user_display_names.sql|database/migrations/034_probability_calculations.sql|database/migrations/035_session_refresh_tokens.sql|database/migrations/036_profile_identity_scope.sql|database/migrations/038_master_array_approval.sql|database/migrations/039_optional_staff_registration.sql|database/migrations/040_night_search.sql|database/migrations/041_workspace_duplicate_history.sql|database/migrations/042_master_approval_without_genotype.sql|database/migrations/043_master_approval_partial_genotypes.sql|database/migrations/044_master_approval_rollback.sql|database/migrations/045_master_rollback_batch_revision.sql|database/migrations/046_workspace_search_result_chunks.sql) ;;
            *) known_release=false ;;
        esac
    done <<< "$schema_changes"
    if [[ "$schema_changes" != *database/migrations/031_allele_references.sql* && "$schema_changes" != *database/migrations/032_genetic_profile_year_identity.sql* && "$schema_changes" != *database/migrations/033_user_display_names.sql* && "$schema_changes" != *database/migrations/034_probability_calculations.sql* && "$schema_changes" != *database/migrations/035_session_refresh_tokens.sql* && "$schema_changes" != *database/migrations/036_profile_identity_scope.sql* && "$schema_changes" != *database/migrations/038_master_array_approval.sql* && "$schema_changes" != *database/migrations/039_optional_staff_registration.sql* && "$schema_changes" != *database/migrations/040_night_search.sql* && "$schema_changes" != *database/migrations/041_workspace_duplicate_history.sql* && "$schema_changes" != *database/migrations/042_master_approval_without_genotype.sql* && "$schema_changes" != *database/migrations/043_master_approval_partial_genotypes.sql* && "$schema_changes" != *database/migrations/044_master_approval_rollback.sql* && "$schema_changes" != *database/migrations/045_master_rollback_batch_revision.sql* && "$schema_changes" != *database/migrations/046_workspace_search_result_chunks.sql* ]]; then
        known_release=false
    fi
    if [[ "$known_release" == true ]]; then
        if [[ "$schema_changes" == *database/migrations/031_allele_references.sql* ]]; then
            echo 'Applying allele reference migration 031.'
            docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/031_allele_references.sql
        fi
        if [[ "$schema_changes" == *database/migrations/032_genetic_profile_year_identity.sql* ]]; then
            echo 'Applying genetic profile year identity migration 032.'
            docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/032_genetic_profile_year_identity.sql
        fi
        if [[ "$schema_changes" == *database/migrations/033_user_display_names.sql* ]]; then
            echo 'Applying user display names and optional email migration 033.'
            docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/033_user_display_names.sql
        fi
    else
        echo 'Database schema files changed. Review the release migration instructions before starting new code:' >&2
        echo "$schema_changes" >&2
        echo "Backup is saved at $backup_file" >&2
        exit 1
    fi
fi

# Если обновление прервалось после git pull, применяем ещё не установленную миграцию.
genetic_year_index_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT indexdef LIKE '%year%' FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_dna_profiles_genetic_object'")"
if [[ "$genetic_year_index_ready" != t ]]; then
    echo 'Installing missing genetic profile year identity indexes (migration 032).'
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/032_genetic_profile_year_identity.sql
fi

# После отдельного git pull (или остановки прежнего скрипта на изменении схемы)
# diff может быть пустым. Наличие таблиц проверяем перед запуском нового кода.
reference_tables_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('allele_reference_sets') IS NOT NULL AND to_regclass('allele_reference_values') IS NOT NULL AND to_regclass('genotype_panel_references') IS NOT NULL")"
if [[ "$reference_tables_ready" != t ]]; then
    echo 'Installing missing allele reference tables (migration 031).'
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/031_allele_references.sql
fi

# Восстановление после отдельного git pull или прерванного обновления.
user_identity_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='display_name') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='email' AND is_nullable='YES')" )"
if [[ "$user_identity_ready" != t ]]; then
    echo 'Installing user display names and optional email (migration 033).'
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/033_user_display_names.sql
fi

probability_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('public.probability_calculations') IS NOT NULL")"
if [[ "$probability_ready" != t ]]; then
    echo 'Installing encrypted probability snapshots (migration 034).'
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/034_probability_calculations.sql
fi


# Revocable refresh-token storage (035), safe to repeat after interrupted updates.
session_refresh_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT COUNT(*)=3 AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='user_sessions' AND column_name='expires_at' AND data_type='timestamp with time zone') FROM information_schema.columns WHERE table_schema='public' AND table_name='user_sessions' AND column_name IN ('refresh_token_hash','refresh_expires_at','session_family_id')")"
if [[ "$session_refresh_ready" != t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/035_session_refresh_tokens.sql
fi


profile_identity_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT indexdef LIKE '%department_id%' FROM pg_indexes WHERE schemaname='public' AND indexname='idx_dna_profiles_year_internal_user'")"
if [[ "$profile_identity_ready" != t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/036_profile_identity_scope.sql
fi


# 038 never enables workspace mode and never assigns approval rights automatically.
workspace_approval_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('workspace_master_approvals') IS NOT NULL AND to_regclass('workspace_master_publication_once') IS NOT NULL AND to_regclass('workspace_publication_run_version') IS NULL")"
if [[ "$workspace_approval_ready" != t ]]; then
    if [[ "$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('personal_workspaces') IS NOT NULL")" == t ]]; then
        docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/038_master_array_approval.sql
    else
        docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q -c 'ALTER TABLE users ADD COLUMN IF NOT EXISTS can_approve_master boolean NOT NULL DEFAULT false'
    fi
fi

# 039 allows absent registration numbers only for workspace employees.
workspace_staff_number_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT COALESCE(bool_or(pg_get_constraintdef(oid) LIKE '%staff%'),false) FROM pg_constraint WHERE conrelid='dna_profiles'::regclass AND conname='workspace_metadata'")"
if [[ "$workspace_staff_number_ready" != t && "$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('personal_workspaces') IS NOT NULL")" == t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/039_optional_staff_registration.sql
fi

# 040 adds durable jobs and shared CPU leases; schedules stay disabled by default.
night_ready="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('workspace_search_cpu_lease') IS NOT NULL AND (to_regclass('personal_workspaces') IS NULL OR to_regclass('workspace_search_jobs') IS NOT NULL)")"
if [[ "$night_ready" != t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/040_night_search.sql
fi

docker compose config --quiet
bash scripts/check-build-memory.sh
# 041 adds an index for duplicate history in workspace mode.
duplicate_history_missing="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('personal_workspaces') IS NOT NULL AND to_regclass('workspace_duplicate_history_scope') IS NULL")"
if [[ "$duplicate_history_missing" == t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/041_workspace_duplicate_history.sql
fi

# 042 keeps the approval gate and permits completed no-genotype proofs for master records.
master_without_genotype_missing="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('workspace_master_approvals') IS NOT NULL AND to_regclass('workspace_master_approval_targets') IS NULL")"
if [[ "$master_without_genotype_missing" == t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/042_master_approval_without_genotype.sql
fi

# 043 allows approved records below the comparison threshold in the master array.
master_partial_proof_missing="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('workspace_master_approval_targets') IS NOT NULL AND to_regprocedure('workspace_partial_master_proof(text,jsonb)') IS NULL")"
if [[ "$master_partial_proof_missing" == t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/043_master_approval_partial_genotypes.sql
fi

# 044 keeps the history needed to revert master publications.
master_rollback_missing="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regprocedure('workspace_partial_master_proof(text,jsonb)') IS NOT NULL AND to_regclass('workspace_master_rollbacks') IS NULL")"
if [[ "$master_rollback_missing" == t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/044_master_approval_rollback.sql
fi

# 045 keeps a large rollback from updating one reference row for each profile.
rollback_batch_missing="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('workspace_master_rollbacks') IS NOT NULL AND to_regprocedure('workspace_master_update_revision()') IS NULL")"
if [[ "$rollback_batch_missing" == t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/045_master_rollback_batch_revision.sql
fi

# 046 is also safe after a separate pull or interrupted update.
search_chunks_missing="$(docker compose exec -T db psql -U dna_user -d dna_analysis -Atq -v ON_ERROR_STOP=1 -c "SELECT to_regclass('public.workspace_search_runs') IS NOT NULL AND to_regclass('public.workspace_search_result_chunks') IS NULL")"
if [[ "$search_chunks_missing" == t ]]; then
    docker compose exec -T db psql -U dna_user -d dna_analysis -v ON_ERROR_STOP=1 -q < database/migrations/046_workspace_search_result_chunks.sql
fi

docker compose build web
./scripts/prepare-runtime.sh
docker compose up -d
for _attempt in {1..30}; do
    web_container="$(docker compose ps -q web)"
    health="$(docker inspect "$web_container" --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' 2>/dev/null || true)"
    if [[ "$health" == healthy ]]; then
        echo "Update complete: $(git log -1 --oneline)"
        echo "Backup: $backup_file"
        docker compose ps
        exit 0
    fi
    sleep 2
done
echo "Update did not pass the health check. Backup: $backup_file" >&2
docker compose logs --tail=60 web >&2
exit 1
