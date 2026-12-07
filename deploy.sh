#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: bash deploy.sh [--env-file PATH] [--project-name NAME]
                     [--origin HTTPS_ORIGIN --admin-email EMAIL]

Deploy 560 Static Deploy with Docker Compose on Linux.
The default environment file is /etc/560deploy/compose.env.
The default Compose project name is 560deploy. Keep the same name on upgrades.
If the environment file is missing, enter the origin and email when prompted
or pass both flags. Initial secrets are generated and saved in the file.
EOF
}

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

env_file=/etc/560deploy/compose.env
project_name=560deploy
origin=
admin_email=

while (( $# )); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --env-file|--project-name|--origin|--admin-email)
      [[ -n ${2:-} && $2 != --* ]] || fail "$1 requires a value."
      case "$1" in
        --env-file) env_file=$2 ;;
        --project-name) project_name=$2 ;;
        --origin) origin=$2 ;;
        --admin-email) admin_email=$2 ;;
      esac
      shift 2
      ;;
    *) fail "Unknown option $1. Run bash deploy.sh --help." ;;
  esac
done

[[ $project_name =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail 'Invalid Compose project name.'
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
[[ -f "$root/docker-compose.yml" ]] || fail 'docker-compose.yml must be next to deploy.sh.'
env_target=$(realpath -m -- "$env_file")
case "$env_target" in
  "$root"|"$root/"*) fail 'Keep the environment file outside the Docker build context.' ;;
esac

command -v docker >/dev/null || fail 'Install Docker Engine and the Docker Compose plugin first.'
docker compose version >/dev/null || fail 'The Docker Compose plugin is unavailable.'
[[ $(docker compose up --help) == *--wait-timeout* ]] || fail 'Update the Docker Compose plugin to a version that supports --wait-timeout.'
docker info --format '{{.ServerVersion}}' >/dev/null || fail 'Cannot access the Docker daemon.'
command -v curl >/dev/null || fail 'Install curl for the local health checks.'

if [[ -e $env_file || -L $env_file ]]; then
  [[ -f $env_file && -r $env_file && -s $env_file ]] || fail 'The environment file must be a readable, nonempty file.'
  [[ -z $origin && -z $admin_email ]] || fail 'Initial setup flags require a new environment file. To change settings, edit the existing env file.'
  printf 'Using the existing environment file %s\n' "$env_file"
else
  containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project_name")
  volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project_name")
  [[ -z $containers && -z $volumes ]] || fail 'This Compose project already has containers or volumes. Restore its original env file before continuing.'
  command -v openssl >/dev/null || fail 'Install OpenSSL to generate initial secrets.'

  if [[ -z $origin ]]; then
    [[ -t 0 ]] || fail 'Pass --origin for unattended initial setup.'
    read -r -p 'Console HTTPS origin (e.g. https://deploy.example.com): ' origin
  fi
  if [[ -z $admin_email ]]; then
    [[ -t 0 ]] || fail 'Pass --admin-email for unattended initial setup.'
    read -r -p 'Initial admin email: ' admin_email
  fi
  origin=${origin%/}
  [[ $origin =~ ^https://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])(:[1-9][0-9]{0,4})?$ ]] || fail 'Enter an HTTPS origin with a host and optional port, without a path.'
  [[ $admin_email =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || fail 'Enter a valid admin email address.'

  umask 077
  mkdir -p -- "$(dirname -- "$env_file")"
  temporary_env=$(mktemp -- "$env_file.XXXXXX")
  trap 'rm -f -- "$temporary_env"' EXIT
  database_password=$(openssl rand -hex 32)
  app_key=$(openssl rand -base64 32)
  admin_password=$(openssl rand -hex 24)
  printf 'PUBLIC_ORIGIN=%s\nPOSTGRES_PASSWORD=%s\nAPP_KEY=%s\nBOOTSTRAP_EMAIL=%s\nBOOTSTRAP_PASSWORD=%s\nSTORAGE_DRIVER=local\n' \
    "$origin" "$database_password" "$app_key" "$admin_email" "$admin_password" >"$temporary_env"
  ln -- "$temporary_env" "$env_file" || fail 'Could not create the environment file. An existing file was preserved.'
  rm -f -- "$temporary_env"
  trap - EXIT
  unset database_password app_key admin_password
  printf 'Created %s. The initial admin password is stored there as BOOTSTRAP_PASSWORD.\n' "$env_file"
fi

# Compose gives shell variables priority. Use the selected file for app settings.
unset PUBLIC_ORIGIN POSTGRES_PASSWORD APP_KEY APP_KEY_VERSION APP_PREVIOUS_KEYS STORAGE_DRIVER \
  S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY \
  BOOTSTRAP_EMAIL BOOTSTRAP_PASSWORD SSO_ISSUER SSO_CLIENT_ID SSO_CLIENT_SECRET SSO_WECHAT_PROVIDER DNS_MANAGED_ZONES
compose=(docker compose -f "$root/docker-compose.yml")
if [[ -f "$root/docker-compose.override.yml" ]]; then
  compose+=(-f "$root/docker-compose.override.yml")
fi
compose+=(--project-name "$project_name" --env-file "$env_file")
"${compose[@]}" config --quiet
"${compose[@]}" build api worker web
"${compose[@]}" up --no-build --detach --wait --wait-timeout 240

for (( attempt = 1; attempt <= 30; attempt++ )); do
  if health=$(curl --noproxy '*' --fail --silent --max-time 3 http://127.0.0.1:4000/api/v1/system/health) &&
    grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' <<<"$health" &&
    grep -Eq '"database"[[:space:]]*:[[:space:]]*true' <<<"$health" &&
    grep -Eq '"redis"[[:space:]]*:[[:space:]]*true' <<<"$health" &&
    grep -Eq '"worker"[[:space:]]*:[[:space:]]*true' <<<"$health" &&
    curl --noproxy '*' --fail --silent --max-time 3 --output /dev/null http://127.0.0.1:3000/; then
    "${compose[@]}" ps
    printf '%s\n' 'Local health checks passed for Web, API, PostgreSQL, Redis and the deployment Worker.'
    printf '%s\n' 'For public access, configure DNS and Nginx TLS as described in docs/OPERATIONS.md.'
    exit 0
  fi
  sleep 2
done

"${compose[@]}" ps >&2 || true
fail 'Local health checks failed. Review API and Worker logs with Docker Compose.'
