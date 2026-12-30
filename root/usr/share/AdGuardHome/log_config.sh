#!/bin/sh
# Apply only the managed log fields to the core's block-style YAML.
set -eu
file=$(readlink -f "$1")
[ -f "$file" ] || exit 1
umask 077
tmp=$(mktemp "${file}.log.XXXXXX")
trap 'rm -f "$tmp"' EXIT
awk '
function fill(   i,k) {
    for (i=1;i<=count;i++) {
        k=keys[i]
        if (!(k in seen)) print indent k ": " value[k]
    }
}
BEGIN {
    count=split("enabled file verbose max_size max_backups compress",keys," ")
    value["enabled"]="true"; value["file"]="/tmp/AdGuardHome.log"
    value["verbose"]="true"; value["max_size"]="2"
    value["max_backups"]="2"; value["compress"]="false"
}
active && /^[^[:space:]#]/ { fill(); active=0 }
/^log:/ {
    if (found++ || $0 !~ /^log:[[:space:]]*(#.*)?$/) { bad=1; exit }
    active=1; indent="  "; print; next
}
active && /^[[:space:]]+[^[:space:]#]/ {
    if (!child++) indent=substr($0,1,match($0,/[^[:space:]]/)-1)
    key=$1; sub(/:$/, "", key)
    if (key in value && $1 == key ":" && index($0,indent key ":")==1) {
        if (seen[key]++) { bad=1; exit }
        suffix=match($0,/[[:space:]]+#/) ? substr($0,RSTART) : ""
        print indent key ": " value[key] suffix; next
    }
}
{ print }
END {
    if (bad) exit 1
    if (!found) { print "log:"; indent="  "; active=1 }
    if (active) fill()
}' "$file" > "$tmp"
if ! cmp -s "$file" "$tmp"; then
    mv "$tmp" "$file"
fi
