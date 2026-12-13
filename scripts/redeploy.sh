#!/usr/bin/env bash
set -euo pipefail

fail() {
    echo "$*" >&2
    exit 1
}

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
[[ -f compose.yaml && -f .env ]] || fail "Для редеплоя нужны compose.yaml и .env установленной V2."
exec 9>"$(git rev-parse --git-path zhrat-redeploy.lock)"
flock -n 9 || fail "Обновление уже выполняется."
[[ $(git branch --show-current) == main ]] || fail "Для обновления нужна ветка main."
changes=$(git status --porcelain)
[[ -z $changes ]] || fail "В рабочей копии есть локальные изменения."

compose=(docker compose --env-file .env)
current=$("${compose[@]}" ps -q app)
[[ -n $current && $current != *$'\n'* ]] || fail "Ожидается один работающий контейнер app."
project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$current")
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail "Не удалось определить проект Compose."
previous=$(docker inspect -f '{{.Image}}' "$current")
builder="zhrat-$project-build"
rollback="zhrat-$project-app:previous"

git fetch origin main
git merge-base --is-ancestor HEAD FETCH_HEAD || fail "Локальная ветка разошлась с origin/main."
git merge --ff-only FETCH_HEAD
revision=$(git rev-parse --short HEAD)
"${compose[@]}" config --quiet
[[ $("${compose[@]}" ps -q app) == "$current" ]] || fail "Изменился проект Compose или контейнер app."

# Резервируем отдельный кеш сборки для каждого окружения.
if ! docker buildx inspect "$builder" >/dev/null 2>&1; then
    docker buildx create --name "$builder" --driver docker-container --driver-opt default-load=true
fi
docker buildx inspect "$builder" | grep -Eq '^Driver:[[:space:]]+docker-container[[:space:]]*$' ||
    fail "Для безопасной очистки нужен отдельный сборщик docker-container."
trap 'docker buildx stop "$builder" >/dev/null || echo "Не удалось остановить сборщик." >&2' EXIT
export ZHRAT_REVISION="$revision"
"${compose[@]}" build --builder "$builder" app
image="$project-app:latest"
[[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") == "$revision" ]] ||
    fail "Новый образ не загружен в Docker. Проверьте имя и метку версии."
expected=$(docker image inspect -f '{{.Id}}' "$image")

# Копию создаёт действующая версия через SQLite backup API на постоянном томе.
"${compose[@]}" exec -T app node dist/cli.js backup
if [[ $(docker inspect -f '{{.State.Health.Status}}' "$current") == healthy ]]; then
    docker image tag "$previous" "$rollback"
else
    fail "Текущий контейнер не прошёл проверку готовности. Проверьте его состояние."
fi

if ! "${compose[@]}" up -d --no-build --wait --wait-timeout 120; then
    "${compose[@]}" ps --all >&2 || true
    fail "Запуск $revision не удался. Проверьте логи и совместимость схемы БД перед откатом на $rollback."
fi
running=$("${compose[@]}" ps -q app)
[[ -n $running && $(docker inspect -f '{{.Image}}' "$running") == "$expected" &&
    $(docker inspect -f '{{.State.Health.Status}}' "$running") == healthy ]] ||
    fail "Приложение не готово. Очистка пропущена."

echo "Запущена версия $revision. Предыдущий образ сохранён как $rollback."
docker image prune --force --filter "label=com.docker.compose.project=$project" ||
    echo "Не удалось очистить образы проекта." >&2
docker buildx prune --builder "$builder" --force --filter 'until=24h' ||
    echo "Не удалось очистить кеш сборки проекта." >&2
