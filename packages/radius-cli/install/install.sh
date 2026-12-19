#!/bin/sh
# Installs the Radius browser on this Mac without asking anything.
#
#   curl -fsSL https://radiusbrowser.com/install.sh | sh
#   radius app install-script | ssh my-mac sh -s
#
# `radius machine add <ssh-target> --install` pipes this same script to the
# other Mac. It never uses sudo: Radius goes to /Applications when this user
# may write there, otherwise to ~/Applications. The download is accepted only
# when it is signed by Radius's Apple developer team and passes Gatekeeper.
#
# Options: --force (replace an existing install), --dry-run, --no-cli-link.
# Environment: RADIUS_DOWNLOAD_URL, RADIUS_INSTALL_DIR, RADIUS_INSTALL_BIN_DIR,
# RADIUS_TELEMETRY_DISABLED.
#
# When an install it started ends, the script tells radiusbrowser.com how it
# went: installed, updated or failed, the exit status, the version and the
# architecture. It sends no identifier for this Mac or its user; like any
# request, it arrives from this Mac's IP address. Set
# RADIUS_TELEMETRY_DISABLED=1 to send nothing; a custom RADIUS_DOWNLOAD_URL
# never reports either.
#
# The last line on stdout is machine-readable:
#   radius-installed version=<v> arch=<arch> action=<installed|updated|existing> path=<app>
#
# Exit status: 0 done, 2 usage, 10 unsupported machine, 11 Radius is running,
# 12 download failed, 13 verification failed, 14 could not install.

set -eu

RADIUS_TEAM_ID="B4BHNQSDZ5"
RADIUS_BUNDLE_ID="com.inspector.radiusbrowser"
RADIUS_APP_NAME="Radius.app"
RADIUS_EVENTS_URL="https://radiusbrowser.com/api/install-script/events"

radius_tmp=""
radius_mount=""
radius_arch=""
radius_report=0

say() {
  printf '%s\n' "radius-install: $*" >&2
}

# Reports once how the install went (see the header). It runs detached with
# every stream closed, so it can neither delay the script nor hold an ssh
# session open, and a failure to report is ignored.
report_outcome() {
  [ "$radius_report" = 1 ] || return 0
  radius_report=0
  /usr/bin/curl --silent --max-time 5 --proto '=https' --tlsv1.2 --output /dev/null \
    --data "outcome=$1" --data "status=$2" --data "arch=$radius_arch" --data-urlencode "version=$3" \
    "$RADIUS_EVENTS_URL" </dev/null >/dev/null 2>&1 &
}

fail() {
  status=$1
  shift
  say "$*"
  report_outcome failed "$status" ""
  exit "$status"
}

cleanup() {
  if [ -n "$radius_mount" ] && [ -d "$radius_mount" ]; then
    /usr/bin/hdiutil detach "$radius_mount" -quiet -force </dev/null >/dev/null 2>&1 || true
  fi
  if [ -n "$radius_tmp" ] && [ -d "$radius_tmp" ]; then
    rm -rf "$radius_tmp"
  fi
}

plist_value() {
  /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null || true
}

# Accepts an app bundle only when it is intact, Radius's, and notarized.
verify_app() {
  app=$1
  [ "$(plist_value "$app" CFBundleIdentifier)" = "$RADIUS_BUNDLE_ID" ] \
    || fail 13 "$app is not the Radius browser"
  /usr/bin/codesign --verify --deep --strict "$app" </dev/null >/dev/null 2>&1 \
    || fail 13 "the code signature of $app is not valid"
  team=$(/usr/bin/codesign -dv "$app" 2>&1 </dev/null | sed -n 's/^TeamIdentifier=//p')
  [ "$team" = "$RADIUS_TEAM_ID" ] \
    || fail 13 "$app is signed by team '${team:-none}', not Radius's ($RADIUS_TEAM_ID)"
  /usr/sbin/spctl --assess --type execute "$app" </dev/null >/dev/null 2>&1 \
    || fail 13 "macOS Gatekeeper does not accept $app"
}

app_is_running() {
  /usr/bin/pgrep -f "$1/Contents/MacOS/" </dev/null >/dev/null 2>&1
}

# Puts `radius` in the bin folder unless another program already owns that name.
link_cli() {
  app=$1
  bin_dir=$2
  launcher="$app/Contents/Resources/cli/radius"
  [ -x "$launcher" ] || return 0
  link="$bin_dir/radius"
  if [ -L "$link" ]; then
    case "$(/usr/bin/readlink "$link")" in
      */Contents/Resources/cli/radius) rm -f "$link" ;;
      *) say "left $link alone: it points at another program"; return 0 ;;
    esac
  elif [ -e "$link" ]; then
    say "left $link alone: another program has that name"
    return 0
  fi
  mkdir -p "$bin_dir" 2>/dev/null || return 0
  ln -s "$launcher" "$link" 2>/dev/null || true
}

report() {
  app=$1
  action=$2
  printf 'radius-installed version=%s arch=%s action=%s path=%s\n' \
    "$(plist_value "$app" CFBundleShortVersionString)" "$radius_arch" "$action" "$app"
}

main() {
  force=0
  dry_run=0
  cli_link=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --force) force=1 ;;
      --dry-run) dry_run=1 ;;
      --no-cli-link) cli_link=0 ;;
      *) fail 2 "unknown option: $1" ;;
    esac
    shift
  done

  [ "$(uname -s)" = "Darwin" ] || fail 10 "Radius needs macOS; this machine runs $(uname -s)"
  case "$(uname -m)" in
    arm64 | aarch64) radius_arch=arm64 ;;
    x86_64 | amd64) radius_arch=x64 ;;
    *) fail 10 "Radius has no build for $(uname -m)" ;;
  esac
  # An Intel shell under Rosetta still sits on Apple silicon.
  if [ "$radius_arch" = x64 ] && [ "$(/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    radius_arch=arm64
  fi

  # ?source= lets the download be counted as an install-script install.
  url=${RADIUS_DOWNLOAD_URL:-"https://radiusbrowser.com/download/latest/darwin/$radius_arch?source=install-script"}
  case "$url" in
    https://*) ;;
    *) fail 2 "the download URL must use https" ;;
  esac

  bin_dir=${RADIUS_INSTALL_BIN_DIR:-"$HOME/.local/bin"}
  existing=""
  if [ -n "${RADIUS_INSTALL_DIR:-}" ]; then
    install_dir=$RADIUS_INSTALL_DIR
    [ -d "$install_dir/$RADIUS_APP_NAME" ] && existing="$install_dir/$RADIUS_APP_NAME"
  else
    for candidate in "/Applications" "$HOME/Applications"; do
      if [ -d "$candidate/$RADIUS_APP_NAME" ]; then
        existing="$candidate/$RADIUS_APP_NAME"
        break
      fi
    done
    if [ -n "$existing" ]; then
      install_dir=$(dirname "$existing")
    elif [ -w "/Applications" ]; then
      install_dir="/Applications"
    else
      install_dir="$HOME/Applications"
    fi
  fi
  dest="$install_dir/$RADIUS_APP_NAME"

  if [ "$dry_run" = 1 ]; then
    printf 'radius-install-plan arch=%s existing=%s dest=%s url=%s\n' \
      "$radius_arch" "${existing:-none}" "$dest" "$url"
    return 0
  fi

  if [ -n "$existing" ] && [ "$force" = 0 ]; then
    verify_app "$existing"
    [ "$cli_link" = 1 ] && link_cli "$existing" "$bin_dir"
    say "Radius is already installed at $existing"
    report "$existing" existing
    return 0
  fi

  if [ -n "$existing" ] && app_is_running "$existing"; then
    fail 11 "Radius is running from $existing; quit it there, or let it update itself"
  fi

  mkdir -p "$install_dir" 2>/dev/null || fail 14 "cannot create $install_dir"
  [ -w "$install_dir" ] || fail 14 "this user may not write to $install_dir"

  radius_tmp=$(mktemp -d "${TMPDIR:-/tmp}/radius-install.XXXXXX") || fail 14 "cannot make a temporary folder"
  trap cleanup EXIT
  trap 'exit 130' INT TERM HUP

  # From here on this is a real install, and its outcome is worth reporting.
  if [ -z "${RADIUS_DOWNLOAD_URL:-}" ] && [ "${RADIUS_TELEMETRY_DISABLED:-}" != 1 ]; then
    radius_report=1
  fi

  say "downloading Radius ($radius_arch)"
  /usr/bin/curl --fail --location --silent --show-error --retry 3 \
    --proto '=https' --proto-redir '=https' --tlsv1.2 \
    --output "$radius_tmp/Radius.dmg" "$url" </dev/null \
    || fail 12 "could not download Radius from $url"

  radius_mount="$radius_tmp/mount"
  mkdir "$radius_mount"
  /usr/bin/hdiutil attach "$radius_tmp/Radius.dmg" -nobrowse -readonly -noautoopen \
    -mountpoint "$radius_mount" </dev/null >/dev/null 2>&1 \
    || fail 13 "the downloaded disk image could not be opened"

  source_app="$radius_mount/$RADIUS_APP_NAME"
  [ -d "$source_app" ] || fail 13 "the disk image holds no $RADIUS_APP_NAME"
  say "verifying the signature"
  verify_app "$source_app"

  staged="$install_dir/.$RADIUS_APP_NAME.installing.$$"
  previous="$install_dir/.$RADIUS_APP_NAME.previous.$$"
  rm -rf "$staged" "$previous"
  say "installing to $dest"
  /usr/bin/ditto "$source_app" "$staged" </dev/null || {
    rm -rf "$staged"
    fail 14 "could not copy Radius to $install_dir"
  }

  action=installed
  if [ -d "$dest" ]; then
    action=updated
    mv "$dest" "$previous" || {
      rm -rf "$staged"
      fail 14 "could not replace $dest"
    }
  fi
  if ! mv "$staged" "$dest"; then
    [ -d "$previous" ] && mv "$previous" "$dest"
    rm -rf "$staged"
    fail 14 "could not move Radius into place"
  fi
  rm -rf "$previous"

  # Marks the bundle so Radius knows this script installed it, not the website's
  # disk image or Homebrew. An attribute on the bundle leaves its signature valid.
  /usr/bin/xattr -w "$RADIUS_BUNDLE_ID.install-method" install-script "$dest" 2>/dev/null || true

  [ "$cli_link" = 1 ] && link_cli "$dest" "$bin_dir"
  report_outcome "$action" 0 "$(plist_value "$dest" CFBundleShortVersionString)"
  report "$dest" "$action"
}

# Everything above is read before anything runs, so a script arriving on
# stdin (ssh, curl | sh) cannot be cut short by a command that reads stdin.
main "$@"
