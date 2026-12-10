#!/bin/sh
# 오라클 중계 VM이 '쉬는 서버'로 회수되지 않게 CPU를 조금 쓴다 (2026-12-10)
# 근거: CLAUDE.md '오라클 VM 주의' — 7일 동안 CPU(95번째 백분위)·네트워크 사용률이 20% 미만이면 회수될 수 있음
#   (오라클 문서 'Reclamation of Idle Compute Instances'. 이 세션에서는 문서 원문을 열지 못해 세부 기준은 다시 확인 필요)
# 하는 일: 매시 7분에 12분 동안 CPU 한 개를 가장 낮은 우선순위(nice 19)로 돌린다 → 시간의 20%는 CPU가 높게 찍힘.
#   tinyproxy(정보나루 중계)가 언제나 먼저 CPU를 쓰므로 수집에는 영향 없음.
# 설치(VM에 SSH로 들어가서 한 번):  sh oracle_keepalive.sh install
# 확인: crontab -l   /  지우기: sh oracle_keepalive.sh remove
LINE="7 * * * * timeout 720 nice -n 19 sh -c 'while :; do :; done' >/dev/null 2>&1 # chaekkok-keepalive"
case "$1" in
  install) (crontab -l 2>/dev/null | grep -v chaekkok-keepalive; echo "$LINE") | crontab - && crontab -l | grep chaekkok ;;
  remove)  crontab -l 2>/dev/null | grep -v chaekkok-keepalive | crontab - && echo "지움" ;;
  *) echo "사용법: sh $0 install | remove" ;;
esac
