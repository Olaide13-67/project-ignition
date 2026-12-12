const menuButton = document.querySelector('.brand-menu-btn');
const mobileNavigation = document.querySelector('.brand-mobile-nav');

if (menuButton && mobileNavigation) {
  menuButton.addEventListener('click', () => {
    const open = menuButton.getAttribute('aria-expanded') === 'true';
    menuButton.setAttribute('aria-expanded', String(!open));
    mobileNavigation.classList.toggle('is-open', !open);
  });
}

const contactForm = document.getElementById('contact-form');
if (contactForm) {
  contactForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const status = contactForm.querySelector('.contact-form-status');
    if (status) {
      status.textContent = 'Thank you. This placeholder form is ready to connect to your preferred enquiry service.';
    }
    contactForm.reset();
  });
}
