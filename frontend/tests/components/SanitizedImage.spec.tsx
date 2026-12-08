import { test, expect } from '@playwright/experimental-ct-react';
import React from 'react';
import { SanitizedImage } from '../../src/components/common/SanitizedImage';
import { sanitizeHttpImageUrl, sanitizeImageUrl } from '../../src/utils/api';

test.describe('Image URL Sanitization', () => {
  test('preserves percent-encoded reserved characters like %2C and %25 without double-encoding', async () => {
    const wikimediaUrl =
      'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a5/Tokyo_National_Museum%2C_Honkan_2010.jpg/330px-Tokyo_National_Museum%2C_Honkan_2010.jpg?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail';

    expect(sanitizeHttpImageUrl(wikimediaUrl)).toBe(wikimediaUrl);
    expect(sanitizeImageUrl(wikimediaUrl)).toBe(wikimediaUrl);

    const literalPercentUrl = 'https://example.com/100%25_pure/img.jpg?a=1%2C2&b=100%off';
    expect(sanitizeHttpImageUrl(literalPercentUrl)).toBe(
      'https://example.com/100%25_pure/img.jpg?a=1%2C2&b=100%25off',
    );
  });

  test('escapes unsafe characters and rejects dangerous or protocol-relative URLs', async () => {
    expect(sanitizeHttpImageUrl("https://example.com/a'b\"c<d>.jpg")).toBe(
      'https://example.com/a%27b%22c%3Cd%3E.jpg',
    );
    expect(sanitizeHttpImageUrl('/api/trips/tokyo/photos/p1?tag=a%2Cb')).toBe(
      '/api/trips/tokyo/photos/p1?tag=a%2Cb',
    );
    expect(sanitizeHttpImageUrl('//evil.example/tracker.png')).toBe('');
    expect(sanitizeHttpImageUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeImageUrl('data:text/html,<script>alert(1)</script>')).toBe('');
  });

  test('SanitizedImage assigns non-double-encoded src attribute to img element', async ({
    mount,
  }) => {
    const wikimediaUrl =
      'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/af/2018_National_Art_Center%2C_Tokyo_2.jpg/330px-2018_National_Art_Center%2C_Tokyo_2.jpg?utm_source=ja.wikipedia.org&utm_campaign=api&utm_content=thumbnail';

    const component = await mount(
      <SanitizedImage src={wikimediaUrl} alt="National Art Center, Tokyo" />,
    );

    await expect(component).toHaveAttribute('src', wikimediaUrl);
  });
});
