// 시험판 앱 설정
// Firebase 동기화 설정: 여기에 넣어 두면 모든 기기에서 따로 붙여넣지 않아도 돼요.
// (Firebase 웹 설정값은 비밀번호가 아니라 공개돼도 되는 값이에요. 데이터 보호는 Firestore 보안 규칙이 담당해요.)
window.APP_CONFIG = {
  firebase: {
    apiKey: 'AIzaSyBIH6DxUf04STjFfg1dtKQzhrYniMRbkWA',
    authDomain: 'siheompan-3eca4.firebaseapp.com',
    projectId: 'siheompan-3eca4',
    storageBucket: 'siheompan-3eca4.firebasestorage.app',
    messagingSenderId: '169719012551',
    appId: '1:169719012551:web:d265a6b167c5ef4f8bb2e2',
  },
  // 개발자 응원(후원) 링크: https 주소를 넣으면 설정 화면과 홈 아래에 버튼이 생겨요. 비워 두면 안 보여요.
  // 예) toss: 'https://toss.me/토스아이디', kakaopay: 'https://qr.kakaopay.com/…'
  support: {
    toss: '',
    kakaopay: '',
  },
  // 문의 이메일: 설정 화면과 홈 아래에 '문의' 링크로 보여요. (개인정보처리방침 privacy.html의 9번은 따로 고쳐야 해요)
  contact: 'jjjyy9999@gmail.com',
  // 광고: 비워 두면 광고 코드를 아예 불러오지 않아요. 승인받은 값을 넣으면 홈(문제집이 있을 때)·오답노트·풀이 결과 화면 맨 아래에 1개씩 나와요.
  // privacy.html 8-2에 광고 안내를 2026-12-18에 올렸어요(그때 기존 이용자가 없어 바로 시행). start가 비어 있으면 값을 넣는 즉시 광고가 나와요.
  // 나중에 광고 회사를 바꾸는 등 안내가 크게 바뀌면 방침을 먼저 고치고, start에 그날부터 7일 뒤 날짜(YYYY-MM-DD)를 넣어요(방침의 '7일 전 알림' 약속).
  // 애드센스를 채우면 애드센스, 아니면 애드핏을 써요. 애드센스에서는 '자동 광고'를 꺼 두세요.
  ads: {
    start: '',
    // 구글 애드센스: 게시자 ID(ca-pub-숫자 16자리)와 광고 단위 ID(숫자). 게시자 ID는 넣어 뒀어요 → 사이트가 승인되면 디스플레이 광고 단위를 만들어 slot에 넣으면 광고가 나와요
    adsense: { client: 'ca-pub-4742142400473888', slot: '' },
    adfit: { unit: '', width: 320, height: 100 }, // 카카오 애드핏: 광고 단위 ID(DAN-…)와 광고 크기
  },
};
