package dev.gtnhassistant.client;

import com.hfstudio.guidenh.guide.Guide;
import com.hfstudio.guidenh.guide.GuidePage;
import com.hfstudio.guidenh.guide.compiler.PageCompiler;
import com.hfstudio.guidenh.guide.compiler.ParsedGuidePage;
import com.hfstudio.guidenh.guide.extensions.ExtensionCollection;
import com.hfstudio.guidenh.guide.indices.PageIndex;
import com.hfstudio.guidenh.guide.internal.GuideRegistry;
import com.hfstudio.guidenh.guide.navigation.NavigationNode;
import com.hfstudio.guidenh.guide.navigation.NavigationTree;
import dev.gtnhassistant.Api;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.util.ResourceLocation;

/** A guide of one page, or one piece of a chat, that lives in memory. GuideNH's list of guides doesn't have it, and no resource pack is involved. */
final class AssistantGuide implements Guide {
    /** GuideNH's own guides all go by this name, one per namespace. Links from one guide to another count on it. */
    private static final String NAME = "guidenh";
    /** The other pages in the sidebar go by this namespace and their IDs. */
    static final String OTHERS = "gtnhassistant-pages";

    /**
     * By namespace. GuideNH loads a page's files a few ticks later, from the guide it shows by then, so each of ours
     * hands out the others' files too.
     */
    private static final Map<String, WeakReference<AssistantGuide>> ALL = new HashMap<>();

    final Pages.Page page;
    final ResourceLocation id, pageId;
    /** Lends its tags and indexes, which come with GuideNH and not with a guide's pages. */
    private final Guide lender;

    private final ParsedGuidePage parsed;
    private final GuidePage compiled;
    private NavigationTree pages = new NavigationTree();

    AssistantGuide(Pages.Page page) throws Api.Refused {
        this(page, "# " + page.title() + "\n\n" + page.markdown());
    }

    /** A piece of a chat, without a title. */
    AssistantGuide(String markdown, Map<String, String> assets) throws Api.Refused {
        this(new Pages.Page("chat", "", markdown, assets), markdown);
    }

    private AssistantGuide(Pages.Page page, String markdown) throws Api.Refused {
        this.page = page;
        // GuideNH remembers models, images and finished nodes by name, so changed content needs a new one.
        String namespace = "gtnhassistant-page-" + Integer.toHexString(page.hashCode());
        id = new ResourceLocation(namespace, NAME);
        pageId = new ResourceLocation(namespace, "page.md");
        ALL.values().removeIf(each -> each.get() == null);
        ALL.put(namespace, new WeakReference<>(this));
        lender = lender();
        parsed = PageCompiler.parse("GTNH Assistant", "en_us", pageId, markdown);
        if (parsed.getParseFailureMessage() != null) throw new Api.Refused(422, parsed.getParseFailureMessage());
        compiled = PageCompiler.compile(this, getExtensions(), parsed);
        Table.dress(compiled.document());
    }

    private static Guide lender() throws Api.Refused {
        Guide own = GuideRegistry.getById(new ResourceLocation(NAME, NAME));
        if (own != null) return own;
        return GuideRegistry.getAll().stream()
                .findFirst()
                .orElseThrow(() -> new Api.Refused(503, "GuideNH hasn't loaded its guides yet"));
    }

    /** Titles by ID, for the sidebar. */
    void list(Map<String, String> titles) {
        var nodes = new LinkedHashMap<ResourceLocation, NavigationNode>();
        titles.forEach((other, title) -> {
            var at = other.equals(page.id()) ? pageId : new ResourceLocation(OTHERS, other);
            // GuideNH puts higher positions first.
            nodes.put(at, new NavigationNode(id, at, title, null, List.of(), titles.size() - nodes.size(), true));
        });
        pages = new NavigationTree(nodes, Map.of(), List.copyOf(nodes.values()));
    }

    GuidePage compiled() {
        return compiled;
    }

    @Override
    public ResourceLocation getId() {
        return id;
    }

    @Override
    public String getDefaultNamespace() {
        return id.getResourceDomain();
    }

    @Override
    public String getContentRootFolder() {
        return NAME;
    }

    @Override
    public ExtensionCollection getExtensions() {
        return lender.getExtensions();
    }

    @Override
    public <T extends PageIndex> T getIndex(Class<T> type) {
        return lender.getIndex(type);
    }

    @Override
    public Collection<ParsedGuidePage> getPages() {
        return List.of(parsed);
    }

    @Override
    public ParsedGuidePage getParsedPage(ResourceLocation asked) {
        return pageExists(asked) ? parsed : null;
    }

    @Override
    public GuidePage getPage(ResourceLocation asked) {
        return pageExists(asked) ? compiled : null;
    }

    /** A page's own files by name, or a picture from another guide. */
    @Override
    public byte[] loadAsset(ResourceLocation asked) {
        var ours = ALL.get(asked.getResourceDomain());
        var from = asked.getResourceDomain().equals(id.getResourceDomain()) ? this : ours == null ? null : ours.get();
        if (from != null) {
            String own = from.page.assets().get(asked.getResourcePath());
            return own == null ? null : own.getBytes(StandardCharsets.UTF_8);
        }
        Guide other = GuideRegistry.getById(new ResourceLocation(asked.getResourceDomain(), NAME));
        return other == null ? null : other.loadAsset(asked);
    }

    @Override
    public NavigationTree getNavigationTree() {
        return pages;
    }

    @Override
    public boolean pageExists(ResourceLocation asked) {
        return pageId.equals(asked);
    }
}
