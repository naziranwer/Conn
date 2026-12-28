#!/usr/bin/env bash
# Writes the signed package list that lets apt install and update Conn from
# useconn.dev/apt:
#
#   bash scripts/apt-repo.sh <conn.deb> <tag> <key id> [out folder]
#
# The list is about 40 KB and goes live with the site (out defaults to
# site/apt). The .deb is not copied: apt asks the site for it, and
# site/_redirects sends that on to the GitHub release. apt checks the file
# against the signed list, so where it comes from does not matter.
#
# The key is read from the usual gpg folder, or from GNUPGHOME.
set -euo pipefail

deb=${1:?which .deb?}; tag=${2:?which release tag?}; key=${3:?which gpg key?}
here=$(cd "$(dirname "$0")/.." && pwd)
out=${4:-$here/site/apt}

[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a release tag: $tag" >&2; exit 1; }
name=$(dpkg-deb -f "$deb" Package); version=$(dpkg-deb -f "$deb" Version); arch=$(dpkg-deb -f "$deb" Architecture)
[ "$name" = conn ] || { echo "$deb is $name, not conn" >&2; exit 1; }
[ "v$version" = "$tag" ] || { echo "$deb is $version, but the tag is $tag" >&2; exit 1; }

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
# apt-ftparchive writes the path it was given, so give it the path on the site.
mkdir -p "$tmp/tree/pool/$tag" "$tmp/apt/dists/stable/main/binary-$arch"
ln -s "$(realpath "$deb")" "$tmp/tree/pool/$tag/conn-$version-$arch.deb"
(cd "$tmp/tree" && apt-ftparchive packages pool) > "$tmp/apt/dists/stable/main/binary-$arch/Packages"
grep -q "^Filename: pool/$tag/conn-$version-$arch.deb$" "$tmp/apt/dists/stable/main/binary-$arch/Packages" \
  || { echo "the list does not name the package" >&2; exit 1; }
gzip -9kn "$tmp/apt/dists/stable/main/binary-$arch/Packages"

# Written outside the folder first, or the file would list itself.
apt-ftparchive -o APT::FTPArchive::Release::Origin=Conn -o APT::FTPArchive::Release::Label=Conn \
  -o APT::FTPArchive::Release::Suite=stable -o APT::FTPArchive::Release::Codename=stable \
  -o "APT::FTPArchive::Release::Architectures=$arch" -o APT::FTPArchive::Release::Components=main \
  release "$tmp/apt/dists/stable" > "$tmp/Release"
mv "$tmp/Release" "$tmp/apt/dists/stable/Release"
gpg --batch --yes --local-user "$key" --clearsign -o "$tmp/apt/dists/stable/InRelease" "$tmp/apt/dists/stable/Release"
gpg --batch --armor --export "$key" > "$tmp/apt/conn.asc"
gpg --batch --verify "$tmp/apt/dists/stable/InRelease" 2>/dev/null

mkdir -p "$out"
rm -rf "$out/dists" "$out/conn.asc"
cp -r "$tmp/apt/." "$out/"
chmod -R a+rX "$out"
echo "Conn $version for $arch is in $out"
