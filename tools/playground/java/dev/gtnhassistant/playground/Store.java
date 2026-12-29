package dev.gtnhassistant.playground;


/** Storage with a sign over it. The assistant counts what's in it. */
public abstract class Store<T extends Store<T>> extends Thing<T> {
    private final String name;
    private boolean usable = true;

    Store(Scene scene, String name, String key) {
        super(scene, key);
        this.name = name;
    }

    /** The assistant only counts what's in it, and refuses to change it. The sign says so. */
    public final T countOnly() {
        usable = false;
        return self();
    }

    final String name() {
        return name;
    }

    final boolean isUsable() {
        return usable;
    }

    abstract void empty();

    /** Puts the scene's items in. It's empty and unlocked before. */
    abstract void fill();
}
