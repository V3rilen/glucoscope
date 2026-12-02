export function showAccount(req, res) {
  res.render('pages/account', { title: 'Account', account: req.user });
}
