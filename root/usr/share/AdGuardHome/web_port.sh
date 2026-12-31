#!/bin/sh
# Read the direct http.address field only. Never use a nested pprof or DNS port.
set -eu
read_port() {
    [ -e "$1" ] || { echo 3000; return; }
    [ -f "$1" ] && [ -r "$1" ] || return 1
    awk -v replacement="${2:-}" '
    function port(value, address) {
        sub(/[[:space:]]+#.*$/, "", value)
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
        if (value ~ /^".*"$/ || value ~ /^\047.*\047$/) value=substr(value,2,length(value)-2)
        if (address && !sub(/^.*:/,"",value)) return 0
        if (value !~ /^[0-9]+$/ || value+0 < 1 || value+0 > 65535) return 0
        return value+0
    }
    {
        line=$0
        sub(/\r$/, "", line)
        if (line ~ /^[^[:space:]#]/) {
            active=(line ~ /^http:[[:space:]]*(#.*)?$/)
            if (line ~ /^http:/ && (!active || seen++)) bad=1
            indent=0
            if (sub(/^bind_port:[[:space:]]*/, "", line)) {
                legacy=port(line,0)
                if (!legacy) bad=1
            }
        } else if (active && line ~ /^ +[^ #]/) {
            depth=match(line,/[^ ]/)
            if (!indent) indent=depth
            if (depth==indent && sub(/^ +address:[[:space:]]*/, "",line)) {
                if (found++ || !(number=port(line,1))) bad=1
                if (replacement && !bad) {
                    pos=match($0,/:[0-9]+["\047]?[[:space:]]*(#.*)?$/)
                    if (!pos) bad=1
                    else {
                        suffix=substr($0,pos+1)
                        sub(/^[0-9]+/,"",suffix)
                        $0=substr($0,1,pos) replacement suffix
                    }
                }
            }
        }
        if (replacement) print
    }
    END {
        if (bad || (replacement && !found)) exit 1
        if (!replacement) print found ? number : (legacy ? legacy : 3000)
    }' "$1"
}

if [ "$1" != --migrate ]; then
    read_port "$1"
    exit
fi

# Import a previous custom override once, only for the stock YAML port.
key=AdGuardHome.AdGuardHome.httpport
old=$(uci -q get "$key") || exit 0
case "$old" in ''|*[!0-9]*) exit 1;; esac
[ "$old" -ge 1 ] && [ "$old" -le 65535 ] || exit 1
path=$(uci -q get AdGuardHome.AdGuardHome.configpath || :)
path=${path:-/etc/AdGuardHome.yaml}
case "$path" in /*) ;; *)
    work=$(uci -q get AdGuardHome.AdGuardHome.workdir || :)
    path=${work:-/usr/bin/AdGuardHome}/$path ;;
esac
if [ "$old" != 3000 ] && [ -f "$path" ]; then
    file=$(readlink -f "$path")
    current=$(read_port "$file")
    if [ "$current" = 3000 ]; then
        umask 077
        tmp=$(mktemp "$file.port.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        cp -p "$file" "$tmp"
        read_port "$file" "$old" >"$tmp"
        [ "$(read_port "$tmp")" = "$old" ] || exit 1
        mv -f "$tmp" "$file"
    fi
fi
uci -q delete "$key"
uci -q commit AdGuardHome
