#!/bin/sh
# 오라클 중계 VM이 '쉬는 서버'로 회수되지 않게 CPU를 조금 쓴다 (2026-12-10)
# 근거(12-10 에고 브라우저로 원문 확인): https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
#   "Oracle will deem virtual machine and bare metal compute instances as idle if, during a 7-day period, the following are true:
#    CPU utilization for the 95th percentile is less than 20% / Network utilization is less than 20% /
#    Memory utilization is less than 20% (applies to A1 shapes only)"
#   → 조건이 '모두' 참일 때만 유휴. CPU 95번째 백분위만 20% 넘기면 유휴가 아님.
#   (유료 계정 전환 시 회수 제외 여부는 이 페이지에 없음 — 확인 안 됨)
# 하는 일: 매시 7분에 12분 동안 CPU 한 개를 가장 낮은 우선순위(nice 19)로 돌린다 → 시간의 20%는 CPU가 높게 찍힘
#   (95번째 백분위는 상위 5%만 높아도 올라가므로 20%면 여유 있음).
#   tinyproxy(정보나루 중계)가 언제나 먼저 CPU를 쓰므로 수집에는 영향 없음.
# 설치(VM에 SSH로 들어가서 한 번):  sh oracle_keepalive.sh install
# 확인: crontab -l   /  지우기: sh oracle_keepalive.sh remove
LINE="7 * * * * timeout 720 nice -n 19 sh -c 'while :; do :; done' >/dev/null 2>&1 # chaekkok-keepalive"
case "$1" in
  install) (crontab -l 2>/dev/null | grep -v chaekkok-keepalive; echo "$LINE") | crontab - && crontab -l | grep chaekkok ;;
  remove)  crontab -l 2>/dev/null | grep -v chaekkok-keepalive | crontab - && echo "지움" ;;
  *) echo "사용법: sh $0 install | remove" ;;
esac
