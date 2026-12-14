<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<#-- Second factor. plan.js turns the single "otp" input into six cells (reference .x-otp); without JavaScript the plain input works. -->
<@layout.registrationLayout art="signin" icon="shield" displayMessage=!messagesPerField.existsError('totp'); section>
    <#if section="header">
        ${msg("plan.otp.title")}
    <#elseif section="subtitle">
        <p class="au-sub">${msg("plan.otp.subtitle")}</p>
    <#elseif section="form">
        <form id="kc-otp-login-form" class="au-form" action="${url.loginAction}" method="post">
            <#if otpLogin.userOtpCredentials?size gt 1>
                <div class="au-otp-choices" role="radiogroup">
                    <#list otpLogin.userOtpCredentials as otpCredential>
                        <input id="kc-otp-credential-${otpCredential?index}" class="sr-only" type="radio" name="selectedCredentialId" value="${otpCredential.id}" <#if otpCredential.id == otpLogin.selectedCredentialId>checked="checked"</#if>>
                        <label for="kc-otp-credential-${otpCredential?index}" class="au-otp-choice" tabindex="${otpCredential?index}">
                            <@icons.icon "shield" 16/><span>${otpCredential.userLabel}</span>
                        </label>
                    </#list>
                </div>
            </#if>

            <div class="field">
                <label for="otp" class="label">${msg("loginOtpOneTime")}</label>
                <div class="au-otp" data-plan-otp data-length="6">
                    <input id="otp" name="otp" autocomplete="one-time-code" type="text" class="input" inputmode="numeric"
                           autofocus aria-invalid="${messagesPerField.existsError('totp')?c}" dir="ltr"
                           <#if messagesPerField.existsError('totp')>aria-describedby="input-error-otp-code"</#if> />
                </div>
                <#if messagesPerField.existsError('totp')>
                    <span id="input-error-otp-code" class="error-text" role="alert" aria-live="polite">
                        <@icons.icon "alert" 12/>${kcSanitize(messagesPerField.get('totp'))?no_esc}
                    </span>
                <#else>
                    <span class="hint">${msg("plan.otp.hint")}</span>
                </#if>
            </div>

            <input class="btn btn-dark btn-lg au-block" name="login" id="kc-login" type="submit" value="${msg("doLogIn")}" />
            <div class="row between au-back-row">
                <a class="btn btn-ghost btn-sm" href="${url.loginRestartFlowUrl}"><@icons.icon "chevLeft" 14 true/>${msg("plan.back")}</a>
            </div>
        </form>
    </#if>
</@layout.registrationLayout>
