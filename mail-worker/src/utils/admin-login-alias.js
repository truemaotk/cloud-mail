import verifyUtils from './verify-utils';

export function adminLoginAlias(c) {
	const alias = c.env.ADMIN_LOGIN_ALIAS;
	if (typeof alias !== 'string' || !c.env.admin || !verifyUtils.isEmail(alias)) return '';
	return new URL(c.req.url).hostname === c.env.ADMIN_LOGIN_ALIAS_HOST ? alias.toLowerCase() : '';
}
