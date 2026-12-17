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
};
